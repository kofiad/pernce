// SPDX-License-Identifier: AGPL-3.0-only
import { asc, eq, gt } from "drizzle-orm";
import {
  batchHash,
  chainVerdict,
  encodeBatch,
  encodeRecord,
  fromBase64,
  parseBatch,
  parseDeviceList,
  recordWithinCutoff,
  RELAY_LIMITS,
  SEAL_OVERHEAD,
  sha256,
  toBase64,
  utf8Decode,
  utf8Encode,
  uuidFromRandom,
  ZERO_HASH,
  type Bundle,
  type PullBatchesResponse,
  type RelayRecord,
  type SyncCollection,
} from "@pernce/core";
import { accounts, syncRelayQuarantine } from "../../db/schema";
import { notifyChange } from "../../data/changes";
import { allPages, type DB } from "../../data/db";
import { COLLECTIONS, COLLECTION_BY_NAME, toPayload } from "../collections";
import { applyIncoming, type IncomingRecord } from "../merge";
import { collectOutbox, collectOversized, finishPush, type OutboxRow } from "../outbox";
import { SyncV2Error } from "./api";
import { nowOf, type DeviceKeys, type V2Context } from "./context";
import { keyFor, openBatch, openHandoffDescriptor, openSnapshot, randomBytes, sealBatch, sealHandoffDescriptor, sealSnapshot } from "../keys";
import {
  awaitingHistory,
  dropQueued,
  getChains,
  getCursor,
  getGapSince,
  getOwnChain,
  getRequeued,
  getTrust,
  handoffWanted,
  inFirstCatchUp,
  queueBatch,
  queuedBatches,
  setAwaitingHistory,
  setChains,
  setCursor,
  setGapSince,
  setFirstCatchUp,
  setHandoffWanted,
  setOwnChain,
  setRequeued,
  type ChainLinkJson,
} from "./store";
import { compressSnapshot, decompressSnapshot } from "./snapshot";
import { adoptKeys, checkHeads, cutoffsOf, digestMismatchDetail, loadBundle, requireTrust, untrusted } from "./trust";
import { applyToStream, batchInOrder, checkpoint, divergentDevices, noteHandoffBound, replaceStream, runDigestChecks, stateKnown, streamEntries, type DigestMismatch } from "./digest";

/** The relay's data path (docs/sync-v2-plan.md 4.10, 4.11): local rows
 * become records, records go out in sealed batches one at a time, pulled
 * batches are checked against their sender's hash chain and the effective
 * cutoff, then merged by last-writer-wins (merge.ts, unchanged), and
 * snapshots carry everything to a device that needs catching up. */

/** Room for the batch header inside the 64 KiB ciphertext cap. */
const BATCH_PLAINTEXT_BYTES = RELAY_LIMITS.batchBytes - SEAL_OVERHEAD - 256;
/** A chain gap that lasts this long asks a peer for a handoff. */
const GAP_HANDOFF_MS = 24 * 3_600_000;
/** Records merged per transaction when importing a snapshot. */
const IMPORT_CHUNK = 500;

type AnyTable = typeof accounts;

export function rowToRecord(collection: SyncCollection, row: Record<string, unknown> & { id: string; updatedAt: string; deleted: boolean }): RelayRecord {
  return {
    collection,
    id: row.id,
    hlc: row.updatedAt,
    deleted: row.deleted,
    payload: row.deleted ? new Uint8Array(0) : utf8Encode(JSON.stringify(toPayload(row))),
  };
}

function toIncoming(r: RelayRecord): IncomingRecord {
  let payload: unknown = null;
  if (!r.deleted) {
    try {
      payload = JSON.parse(utf8Decode(r.payload));
    } catch {
      payload = undefined; // invalid: the collection's parse rejects it
    }
  }
  return { id: r.id, collection: r.collection, hlc: r.hlc, deleted: r.deleted, payload };
}

// ---------------------------------------------------------------------------
// Outbox: rows → queued batch plaintexts → sealed and posted, one at a time

/** Moves this device's changed rows into the batch queue, in one
 * transaction with the push mark, so a crash can't lose or double them.
 * Returns how many rows were too large for any batch. */
export function fillOutbox(db: DB, deviceId: string): number {
  let tooLargeCount = 0;
  db.transaction((tx) => {
    const { rows, mark } = collectOutbox(tx);
    const inOutbox = new Set(rows.map(({ row }) => row.id));
    const all = [...rows];
    for (const o of [...collectOversized(tx), ...collectRequeued(tx)]) {
      if (inOutbox.has(o.row.id)) continue;
      inOutbox.add(o.row.id);
      all.push(o);
    }
    setRequeued(tx, []);
    if (all.length === 0) return;
    const tooLarge: OutboxRow[] = [];
    const queued: OutboxRow[] = [];
    let own = getOwnChain(tx) ?? { deviceSeq: 0, hash: toBase64(ZERO_HASH) };
    let current: RelayRecord[] = [];
    let size = 0;
    const flush = () => {
      if (current.length === 0) return;
      const plaintext = encodeBatch({ deviceId, deviceSeq: own.deviceSeq + 1, prevHash: fromBase64(own.hash), records: current });
      own = { deviceSeq: own.deviceSeq + 1, hash: toBase64(batchHash(plaintext)) };
      queueBatch(tx, own.deviceSeq, plaintext);
      current = [];
      size = 0;
    };
    for (const o of all) {
      const record = rowToRecord(o.def.collection, o.row);
      const bytes = encodeRecord(record).length + 4;
      if (bytes > BATCH_PLAINTEXT_BYTES) {
        tooLarge.push(o);
        continue;
      }
      if (size + bytes > BATCH_PLAINTEXT_BYTES || current.length >= RELAY_LIMITS.batchRecords) flush();
      current.push(record);
      size += bytes;
      queued.push(o);
    }
    flush();
    setOwnChain(tx, own);
    finishPush(tx, mark, queued.map((o) => o.row), tooLarge);
    tooLargeCount = tooLarge.length;
  });
  return tooLargeCount;
}

/** The rows importHandoff asked to push again, as they are now. */
function collectRequeued(db: DB): OutboxRow[] {
  const out: OutboxRow[] = [];
  for (const { collection, id } of getRequeued(db)) {
    const def = COLLECTION_BY_NAME.get(collection as SyncCollection);
    if (!def) continue;
    const t = def.table as unknown as AnyTable;
    const row = db.select().from(t).where(eq(t.id, id)).get();
    if (row) out.push({ def, row: row as OutboxRow["row"] });
  }
  return out;
}

/** Local rows the stream state doesn't hold, or holds at an older HLC:
 * after taking another device's stream state (a handoff), these are
 * writes the relay never carried to that device, so they go out again. */
function rowsMissingFromStream(db: DB): { collection: string; id: string }[] {
  const stream = new Map(streamEntries(db).map((e) => [`${e.collection}\u0000${e.id}`, e.hlc]));
  const out: { collection: string; id: string }[] = [];
  for (const def of COLLECTIONS) {
    const t = def.table as unknown as AnyTable;
    const rows = allPages((afterId, limit) =>
      db
        .select({ id: t.id, updatedAt: t.updatedAt })
        .from(t)
        .where(afterId === null ? undefined : gt(t.id, afterId))
        .orderBy(asc(t.id))
        .limit(limit)
        .all(),
    );
    for (const r of rows) {
      const hlc = stream.get(`${def.collection}\u0000${r.id}`);
      if (hlc === undefined || hlc < r.updatedAt) out.push({ collection: def.collection, id: r.id });
    }
  }
  return out;
}

/** Seals and posts queued batches in order, each under the current key.
 * Returns how many went out. A `key_changed` means a rotation happened:
 * the caller adopts the keys and calls again (the plaintext is the same,
 * so the chain is unbroken). */
export async function drainOutbox(ctx: V2Context, secrets: DeviceKeys, bundle: Bundle): Promise<number> {
  let sent = 0;
  for (;;) {
    const [next] = queuedBatches(ctx.db);
    if (!next) return sent;
    const key = keyFor(bundle, bundle.keyVersion)!;
    const ciphertext = sealBatch(key, bundle.keyVersion, secrets.deviceId, next.plaintext);
    const { seq } = await ctx.api.postBatch(bundle.keyVersion, toBase64(ciphertext));
    ctx.db.transaction((tx) => {
      dropQueued(tx, next.deviceSeq);
      // Nothing came in between: the cursor moves past this batch now, as
      // pulling it back would. Left behind it, a device closed right after
      // a push would find its cursor expired 30 days later, over a batch of
      // its own (#77).
      if (seq === getCursor(tx) + 1) {
        applyToStream(tx, parseBatch(next.plaintext).records, bundle.keyVersion);
        setCursor(tx, seq);
        checkpoint(tx, seq);
      }
      // Our own batch, as a receiver will see it: pulling it back is a skip.
      setChains(tx, { ...getChains(tx), [secrets.deviceId]: { deviceSeq: next.deviceSeq, hash: toBase64(batchHash(next.plaintext)) } });
    });
    sent++;
  }
}

// ---------------------------------------------------------------------------
// Pull: batches after the cursor, checked and merged

export type PullOutcome = {
  applied: number;
  rejected: number;
  /** the last page, for its account state */
  page: PullBatchesResponse | null;
  /** stopped at a chain gap (not caught up) */
  gap: boolean;
  /** the relay no longer keeps batches this old */
  expired: boolean;
  /** devices whose head report disagrees with this device's state digest
   * at the same seq (4.12), from the last page */
  divergent: string[];
};

/** Pulls and applies until caught up, or until a gap. Adopts new keys (and
 * learns new devices) on the way when a batch needs them. */
export async function pullAll(ctx: V2Context, secrets: DeviceKeys): Promise<PullOutcome & { bundle: Bundle }> {
  const { db, api } = ctx;
  let bundle = await loadBundle(ctx, secrets);
  const out: PullOutcome = { applied: 0, rejected: 0, page: null, gap: false, expired: false, divergent: [] };
  const mismatch = (m: DigestMismatch | null) => {
    if (m) untrusted(ctx, { kind: "record", detail: digestMismatchDetail(m) });
  };
  for (;;) {
    let page: PullBatchesResponse;
    try {
      page = await api.pullBatches(getCursor(db));
    } catch (e) {
      if (e instanceof SyncV2Error && e.code === "cursor_expired") {
        out.expired = true;
        await askForHandoff(ctx);
        return { ...out, bundle };
      }
      throw e;
    }
    out.page = page;
    if (page.keyVersion > requireTrust(ctx).keyVersion) bundle = await adoptKeys(ctx, secrets, await api.keys(requireTrust(ctx).keyVersion));
    for (const b of page.batches) {
      let trust = requireTrust(ctx);
      const firstCatchUp = inFirstCatchUp(db);
      const known = () => !!trust.seenDevices[b.deviceId] || !!getChains(db)[b.deviceId];
      if (b.keyVersion > trust.keyVersion || !known()) {
        bundle = await adoptKeys(ctx, secrets, await api.keys(trust.keyVersion));
        trust = requireTrust(ctx);
        // A sender this device never saw: fine under an older key (a device
        // removed before this one joined; the cutoff bounds it) or during the
        // first catch-up; under the current key it must be in the list.
        if (!known() && b.keyVersion === trust.keyVersion && !firstCatchUp) {
          untrusted(ctx, { kind: "record", detail: `batch ${b.seq} from an unknown device ${b.deviceId}` });
        }
      }
      // Once a version was rotated away at seq S, the relay takes nothing
      // more under it: an old-key batch after S was made up or moved (4.12).
      if (!batchInOrder(db, b.keyVersion, b.seq)) untrusted(ctx, { kind: "record", detail: `batch ${b.seq} is under key version ${b.keyVersion}, after that version was renewed` });
      const key = keyFor(bundle, b.keyVersion);
      const plain = key && openBatch(key, b.keyVersion, b.deviceId, fromBase64(b.ciphertext));
      if (!plain) untrusted(ctx, { kind: "record", detail: `batch ${b.seq} (key version ${b.keyVersion}) doesn't open` });
      let batch;
      try {
        batch = parseBatch(plain);
      } catch (e) {
        return untrusted(ctx, { kind: "record", detail: `batch ${b.seq}: ${(e as Error).message}` });
      }
      if (batch.deviceId !== b.deviceId) untrusted(ctx, { kind: "record", detail: `batch ${b.seq} names another sender` });
      const hash = batchHash(plain);
      const chains = getChains(db);
      const last = chains[b.deviceId];
      // This device's own chain is already at the last batch it posted
      // (drainOutbox), so after posting several in one run the earlier ones
      // come back with a lower number: they're its own, not a gap.
      const ownAlready = b.deviceId === secrets.deviceId && !!last && batch.deviceSeq <= last.deviceSeq;
      const verdict = ownAlready ? "skip" : !last && (inFirstCatchUp(db) || awaitingHistory(db)) ? "apply" : chainVerdict(last && { deviceSeq: last.deviceSeq, hash: fromBase64(last.hash) }, batch, hash);
      if (verdict === "gap") {
        out.gap = true;
        const since = getGapSince(db);
        if (!since) setGapSince(db, new Date(nowOf(ctx)).toISOString());
        else if (nowOf(ctx) - new Date(since).getTime() > GAP_HANDOFF_MS) await askForHandoff(ctx);
        return { ...out, bundle };
      }
      const link: ChainLinkJson = { deviceSeq: batch.deviceSeq, hash: toBase64(hash) };
      // The stream state is now complete up to just before this batch:
      // any rotation committed to a seq below it can be checked.
      mismatch(runDigestChecks(db, b.seq - 1));
      if (verdict === "skip") {
        // Already merged (this device's own batch): still part of the stream.
        db.transaction((tx) => {
          applyToStream(tx, batch.records, b.keyVersion);
          setCursor(tx, b.seq);
          setGapSince(tx, null);
        });
        continue;
      }
      // A record dated after its key version's cutoff is dropped, not
      // applied: an old key can't write after a removal. An honest record
      // lands here only if its device's clock ran ahead by more than the
      // drift bound (data/meta.ts rotationCutoff), which shouldn't stop sync.
      const cutoffs = cutoffsOf(bundle);
      const within = batch.records.filter((r) => recordWithinCutoff(r.hlc, b.keyVersion, bundle.keyVersion, cutoffs));
      const dropped = batch.records.length - within.length;
      if (dropped > 0) console.warn(`Sync: dropped ${dropped} record(s) of batch ${b.seq}, dated after key version ${b.keyVersion}'s cutoff`);
      const res = applyRecords(db, within, (tx) => {
        // Every record of the batch, cutoff or not: devices agree on the stream.
        applyToStream(tx, batch.records, b.keyVersion);
        setChains(tx, { ...getChains(tx), [b.deviceId]: link });
        setCursor(tx, b.seq);
        setGapSince(tx, null);
      });
      out.applied += res.applied;
      out.rejected += res.rejected + dropped;
      if (batch.records.length) notifyChange();
    }
    if (page.batches.length === 0) setCursor(db, Math.max(getCursor(db), page.cursor));
    checkpoint(db, getCursor(db));
    if (!page.hasMore) {
      mismatch(runDigestChecks(db, getCursor(db)));
      const heads = checkHeads(ctx, requireTrust(ctx), page.heads ?? []);
      if (!handoffWanted(db)) out.divergent = divergentDevices(db, heads, secrets.deviceId, getCursor(db));
      setFirstCatchUp(db, false);
      if (out.applied > 0 || !retriedSinceLaunch.has(db)) {
        retriedSinceLaunch.add(db);
        out.applied += retryQuarantine(db);
      }
      return { ...out, bundle };
    }
  }
}

/** Databases whose quarantine has been retried since the app started. */
const retriedSinceLaunch = new WeakSet<object>();

/** Merges records (last writer wins, merge.ts) in one transaction with
 * `alsoInTx` (the cursor and chain map, for a pulled batch). Records that
 * break a rule here go to the quarantine; any record replaces an older
 * quarantined write of the same row, a tombstone included. */
export function applyRecords(db: DB, records: RelayRecord[], alsoInTx?: (tx: DB) => void): { applied: number; rejected: number } {
  const incoming = records.map(toIncoming);
  const rejected = applyIncoming(db, incoming, (tx, failed) => {
    const failedIds = new Set(failed.map((f) => f.id));
    for (const r of records) {
      const held = tx.select({ hlc: syncRelayQuarantine.hlc }).from(syncRelayQuarantine).where(eq(syncRelayQuarantine.id, r.id)).get();
      if (failedIds.has(r.id)) {
        if (held && held.hlc > r.hlc) continue;
        const reason = failed.find((f) => f.id === r.id)!.reason;
        const values = { collection: r.collection, hlc: r.hlc, deleted: r.deleted, payload: utf8Decode(r.payload), reason };
        tx.insert(syncRelayQuarantine).values({ id: r.id, ...values }).onConflictDoUpdate({ target: syncRelayQuarantine.id, set: values }).run();
      } else if (held && held.hlc <= r.hlc) {
        tx.delete(syncRelayQuarantine).where(eq(syncRelayQuarantine.id, r.id)).run();
      }
    }
    alsoInTx?.(tx);
  });
  return { applied: incoming.length - rejected.length, rejected: rejected.length };
}

/** Tries quarantined records again: what was wrong may have been put right
 * by a later record, or by an app update. Returns how many settled. */
export function retryQuarantine(db: DB): number {
  const held = db.select().from(syncRelayQuarantine).all();
  if (held.length === 0) return 0;
  const incoming = held.map((h) => toIncoming({ collection: h.collection as SyncCollection, id: h.id, hlc: h.hlc, deleted: h.deleted, payload: utf8Encode(h.payload) }));
  const rejected = applyIncoming(db, incoming, (tx, failed) => {
    const still = new Map(failed.map((f) => [f.id, f.reason]));
    for (const h of held) {
      const reason = still.get(h.id);
      if (reason === undefined) tx.delete(syncRelayQuarantine).where(eq(syncRelayQuarantine.id, h.id)).run();
      else tx.update(syncRelayQuarantine).set({ reason }).where(eq(syncRelayQuarantine.id, h.id)).run();
    }
  });
  return incoming.length - rejected.length;
}

// ---------------------------------------------------------------------------
// Handoffs

export async function askForHandoff(ctx: V2Context) {
  setHandoffWanted(ctx.db, true);
  await ctx.api.requestHandoff();
}

/** Asks again if the server no longer has this device's request: the first
 * one didn't get through, or the handoff that answered it was unusable (a
 * rotation came in between) or expired. */
export async function keepAskingForHandoff(ctx: V2Context, secrets: DeviceKeys, page: PullBatchesResponse) {
  if (handoffWanted(ctx.db) && !page.handoffRequests.includes(secrets.deviceId)) await ctx.api.requestHandoff();
}

/** Every linked device is waiting for older history, this one included: the
 * one that had it all is gone. They then answer each other, or they'd wait
 * forever. The first to import stops waiting, with both devices' rows, and
 * answers the other at its next sync, so both end up with everything that's
 * left. A list that isn't the server's latest proves nothing: a device in
 * the newer one may have the history. */
export function everyoneWaits(db: DB, page: PullBatchesResponse): boolean {
  const trust = getTrust(db);
  if (!awaitingHistory(db) || !trust || trust.listVersion !== page.listVersion) return false;
  return parseDeviceList(fromBase64(trust.listBytes)).devices.every((d) => page.handoffRequests.includes(d.id));
}

/** With no other device in the list, nobody can send older history: this
 * device stops waiting for it (#77). */
export function stopWaitingIfAlone(db: DB) {
  if (!awaitingHistory(db)) return;
  const trust = getTrust(db);
  if (!trust || parseDeviceList(fromBase64(trust.listBytes)).devices.length > 1) return;
  db.transaction((tx) => {
    setAwaitingHistory(tx, false);
    setHandoffWanted(tx, false);
  });
}

/** Every synced row, tombstones included, in record form. */
export function snapshotRecords(db: DB): RelayRecord[] {
  const out: RelayRecord[] = [];
  for (const def of COLLECTIONS) {
    const t = def.table as unknown as AnyTable;
    const rows = allPages((afterId, limit) =>
      db
        .select()
        .from(t)
        .where(afterId === null ? undefined : gt(t.id, afterId))
        .orderBy(asc(t.id))
        .limit(limit)
        .all(),
    );
    for (const row of rows) out.push(rowToRecord(def.collection, row as never));
  }
  return out;
}

/** Answers another device's handoff request (4.11): the whole synced state
 * at the seq this device has applied, sealed so only a holder of the
 * current data key can open the descriptor, bound to the target. Call
 * only right after a pull that caught up. Returns false if another device
 * is already answering. Throws HandoffTooBig if the data can't fit. */
export async function answerHandoff(ctx: V2Context, secrets: DeviceKeys, bundle: Bundle, targetDeviceId: string): Promise<boolean> {
  const snapshot = compressSnapshot({
    seq: getCursor(ctx.db),
    chains: Object.entries(getChains(ctx.db)).map(([deviceId, c]) => ({ deviceId, deviceSeq: c.deviceSeq, hash: fromBase64(c.hash) })),
    records: snapshotRecords(ctx.db),
    state: stateKnown(ctx.db) ? streamEntries(ctx.db) : null,
  });
  const handoffId = uuidFromRandom(randomBytes(16));
  const blobKey = randomBytes(32);
  const blob = sealSnapshot(blobKey, handoffId, snapshot);
  const chunkSize = RELAY_LIMITS.handoffChunkBytes;
  const chunks = Math.ceil(blob.length / chunkSize);
  const sealedDesc = sealHandoffDescriptor(keyFor(bundle, bundle.keyVersion)!, bundle.keyVersion, {
    handoffId,
    targetDeviceId,
    sourceDeviceId: secrets.deviceId,
    seq: getCursor(ctx.db),
    blobHash: sha256(blob),
    size: blob.length,
    blobKey,
  });
  try {
    await ctx.api.createHandoff({ handoffId, targetDeviceId, keyVersion: bundle.keyVersion, sealedDesc: toBase64(sealedDesc), size: blob.length, chunks });
  } catch (e) {
    if (e instanceof SyncV2Error && (e.code === "handoff_taken" || e.code === "not_found")) return false;
    throw e;
  }
  for (let n = 0; n < chunks; n++) await ctx.api.putHandoffChunk(handoffId, n, toBase64(blob.subarray(n * chunkSize, (n + 1) * chunkSize)));
  await ctx.api.completeHandoff(handoffId);
  return true;
}

/** Imports a handoff addressed to this device, if one has arrived: checks
 * the descriptor (current key, names this device), the blob's hash and
 * size, merges every record by last-writer-wins (so this device's own
 * unsynced edits survive), takes the snapshot's chain map, seq and stream
 * state (with its digest, 4.12), and deletes it. True if one was imported. */
export async function importHandoff(ctx: V2Context, secrets: DeviceKeys, bundle: Bundle): Promise<boolean> {
  if (!handoffWanted(ctx.db)) return false;
  const { handoffs } = await ctx.api.listHandoffs();
  for (const h of handoffs) {
    const trust = requireTrust(ctx);
    if (h.keyVersion !== bundle.keyVersion || !trust.seenDevices[h.sourceDeviceId]) {
      await ctx.api.deleteHandoff(h.handoffId);
      continue;
    }
    const d = openHandoffDescriptor(keyFor(bundle, h.keyVersion)!, h.keyVersion, h.handoffId, secrets.deviceId, fromBase64(h.sealedDesc));
    if (!d || d.sourceDeviceId !== h.sourceDeviceId || d.size !== h.size) {
      await ctx.api.deleteHandoff(h.handoffId);
      continue;
    }
    const parts: Uint8Array[] = [];
    for (let n = 0; n < h.chunks; n++) parts.push(fromBase64((await ctx.api.getHandoffChunk(h.handoffId, n)).data));
    const blob = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) {
      blob.set(p, o);
      o += p.length;
    }
    const plain = blob.length === d.size && toBase64(sha256(blob)) === toBase64(d.blobHash) ? openSnapshot(d.blobKey, d.handoffId, blob) : null;
    if (!plain) {
      await ctx.api.deleteHandoff(h.handoffId);
      continue;
    }
    let snapshot;
    try {
      snapshot = decompressSnapshot(plain);
    } catch (e) {
      // Another version's format, or damaged: ask again rather than fail
      // every sync until it expires.
      console.warn("Sync: a handoff couldn't be read", e);
      await ctx.api.deleteHandoff(h.handoffId);
      continue;
    }
    for (let i = 0; i < snapshot.records.length; i += IMPORT_CHUNK) {
      applyRecords(ctx.db, snapshot.records.slice(i, i + IMPORT_CHUNK));
    }
    ctx.db.transaction((tx) => {
      const chains: Record<string, ChainLinkJson> = {};
      for (const c of snapshot.chains) chains[c.deviceId] = { deviceSeq: c.deviceSeq, hash: toBase64(c.hash) };
      // This device's own batches still waiting keep their place in its chain.
      const own = getChains(tx)[secrets.deviceId];
      if (own) chains[secrets.deviceId] = own;
      setChains(tx, chains);
      setCursor(tx, snapshot.seq);
      replaceStream(tx, snapshot.state, snapshot.seq);
      noteHandoffBound(tx, h.keyVersion, snapshot.seq);
      if (snapshot.state) setRequeued(tx, rowsMissingFromStream(tx));
      setGapSince(tx, null);
      setHandoffWanted(tx, false);
      setAwaitingHistory(tx, false);
    });
    await ctx.api.deleteHandoff(h.handoffId);
    notifyChange();
    return true;
  }
  return false;
}
