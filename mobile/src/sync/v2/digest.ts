import { and, eq } from "drizzle-orm";
import {
  applyStateEntry,
  batchBeforeRotation,
  bytesEqual,
  digestOf,
  emptyDigest,
  fromBase64,
  stateEntryOf,
  toBase64,
  type HeadReportWire,
  type KeyTransition,
  type RelayRecord,
  type StateEntry,
  type SyncCollection,
} from "@pernce/core";
import type { DB } from "../../data/db";
import { getMeta, setMeta } from "../../data/meta";
import { syncStreamState } from "../../db/schema";
import { DIGEST_KEYS as K } from "./store";

/** The stream state and its digest on this device (docs/sync-v2-plan.md
 * 4.12, issue #40). Every batch the pull accepts, this device's own
 * included, goes into `sync_stream_state` by last-writer-wins, in the same
 * transaction that moves the cursor, so the digest is always the digest of
 * the stream up to the cursor. Records dropped by the cutoff stay in: the
 * stream state is about which batches arrived, and every device must agree
 * on it whatever it later keeps.
 *
 * The digest is checked two ways: against each rotation's
 * `oldStateDigest` when this device's state passes the rotation's seq (a
 * mismatch is a dropped or injected batch: keys_untrusted), and against
 * other devices' head reports at a seq this device has a checkpoint for (a
 * mismatch is a divergence: re-sync from a handoff). A device that joined
 * without the whole stream (a link before its handoff arrives, a recovery
 * after batches were pruned) doesn't know its state: it reports and
 * checks nothing until a handoff gives it one. */

/** Checkpoints kept: (seq, digest) pairs, newest last. */
const CHECKPOINTS = 64;

type Checkpoint = { seq: number; digest: string };
/** A rotation whose seq this device hasn't passed yet. */
type PendingCheck = { fromVersion: number; seq: number; digest: string };

const json = <T>(db: DB, key: string, fallback: T): T => {
  const v = getMeta(db, key);
  return v === null ? fallback : (JSON.parse(v) as T);
};

export const stateKnown = (db: DB) => getMeta(db, K.stateKnown) === "1";

export function getDigest(db: DB): Uint8Array {
  const v = getMeta(db, K.digest);
  return v ? fromBase64(v) : emptyDigest();
}

/** Starts the stream state over: empty, and known (a new account, a start
 * over, a recovery from seq 0) or not (a link, a recovery after a prune). */
export function resetStream(db: DB, known: boolean) {
  db.delete(syncStreamState).run();
  setMeta(db, K.digest, null);
  setMeta(db, K.stateKnown, known ? "1" : null);
  setMeta(db, K.checkpoints, null);
  setMeta(db, K.digestChecks, null);
}

/** Takes a handoff snapshot's stream state (null: the source didn't know
 * its own). Pending rotation checks at or below `seq` can't be run any
 * more and are dropped; later ones stay. */
export function replaceStream(db: DB, entries: StateEntry[] | null, seq: number) {
  db.delete(syncStreamState).run();
  for (const e of entries ?? []) db.insert(syncStreamState).values(rowOf(e)).run();
  setMeta(db, K.digest, entries ? toBase64(digestOf(entries)) : null);
  setMeta(db, K.stateKnown, entries ? "1" : null);
  setMeta(db, K.checkpoints, null);
  setChecks(
    db,
    getChecks(db).filter((c) => c.seq > seq),
  );
  if (entries) checkpoint(db, seq);
}

const rowOf = (e: StateEntry) => ({
  collection: e.collection,
  id: e.id,
  hlc: e.hlc,
  keyVersion: e.keyVersion,
  deleted: e.deleted,
  payloadHash: toBase64(e.payloadHash),
});

const entryOf = (r: typeof syncStreamState.$inferSelect): StateEntry => ({
  collection: r.collection as SyncCollection,
  id: r.id,
  hlc: r.hlc,
  keyVersion: r.keyVersion,
  deleted: r.deleted,
  payloadHash: fromBase64(r.payloadHash),
});

/** Every entry, for a snapshot: sorted by collection, then id. */
export function streamEntries(db: DB): StateEntry[] {
  return db
    .select()
    .from(syncStreamState)
    .all()
    .map(entryOf)
    .sort((a, b) => (a.collection !== b.collection ? (a.collection < b.collection ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Adds one accepted batch's records (call inside the transaction that
 * moves the cursor past it). */
export function applyToStream(tx: DB, records: RelayRecord[], keyVersion: number) {
  let digest = getDigest(tx);
  for (const r of records) {
    const stored = tx
      .select()
      .from(syncStreamState)
      .where(and(eq(syncStreamState.collection, r.collection), eq(syncStreamState.id, r.id)))
      .get();
    const next = applyStateEntry(digest, stored && entryOf(stored), stateEntryOf(r, keyVersion));
    if (!next) continue;
    digest = next.digest;
    const row = rowOf(next.winner);
    tx.insert(syncStreamState)
      .values(row)
      .onConflictDoUpdate({ target: [syncStreamState.collection, syncStreamState.id], set: row })
      .run();
  }
  setMeta(tx, K.digest, toBase64(digest));
}

/** Remembers the digest at `seq` (the state up to the cursor). */
export function checkpoint(db: DB, seq: number) {
  if (!stateKnown(db)) return;
  const list = json<Checkpoint[]>(db, K.checkpoints, []).filter((c) => c.seq !== seq);
  list.push({ seq, digest: toBase64(getDigest(db)) });
  list.sort((a, b) => a.seq - b.seq);
  setMeta(db, K.checkpoints, JSON.stringify(list.slice(-CHECKPOINTS)));
}

/** This device's digest at `seq`, if it knows it: the current one when
 * `seq` is the cursor, else a checkpoint. */
export function digestAt(db: DB, seq: number, cursor: number): Uint8Array | null {
  if (!stateKnown(db)) return null;
  if (seq === cursor) return getDigest(db);
  const c = json<Checkpoint[]>(db, K.checkpoints, []).find((x) => x.seq === seq);
  return c ? fromBase64(c.digest) : null;
}

// ---- rotations ----

export const rotationSeqs = (db: DB) => new Map(Object.entries(json<Record<string, number>>(db, K.rotationSeqs, {})).map(([v, s]) => [Number(v), s]));

/** False if a batch under `keyVersion` at `seq` comes after that
 * version's rotation (core batchBeforeRotation). For versions rotated
 * before this device joined by a handoff, whose transitions it never
 * saw, the handoff's seq stands in: its source answered under the
 * current key, caught up past every earlier rotation. */
export function batchInOrder(db: DB, keyVersion: number, seq: number): boolean {
  const seqs = rotationSeqs(db);
  const end = json<{ belowVersion: number; seq: number } | null>(db, K.oldVersionsEnd, null);
  if (end && keyVersion < end.belowVersion && !seqs.has(keyVersion)) return seq <= end.seq;
  return batchBeforeRotation(keyVersion, seq, seqs);
}

/** After a handoff under `keyVersion` at `seq`: no batch under an older
 * version can come after `seq`. */
export function noteHandoffBound(db: DB, keyVersion: number, seq: number) {
  setMeta(db, K.oldVersionsEnd, JSON.stringify({ belowVersion: keyVersion, seq }));
}

const getChecks = (db: DB) => json<PendingCheck[]>(db, K.digestChecks, []);
const setChecks = (db: DB, checks: PendingCheck[]) => setMeta(db, K.digestChecks, checks.length ? JSON.stringify(checks) : null);

export type DigestMismatch = { fromVersion: number; seq: number };

/** Notes transitions this device just accepted: their seqs (for
 * batchInOrder) and their digests, checked now if this device has its
 * state at that seq, kept until the pull passes it if the seq is ahead,
 * dropped if it's behind and no checkpoint remains. Returns the first
 * mismatch. */
export function noteTransitions(db: DB, transitions: KeyTransition[], cursor: number): DigestMismatch | null {
  const seqs = json<Record<string, number>>(db, K.rotationSeqs, {});
  const checks = getChecks(db);
  let mismatch: DigestMismatch | null = null;
  for (const t of transitions) {
    seqs[t.fromVersion] = t.seq;
    if (!t.oldStateDigest || !stateKnown(db)) continue;
    if (t.seq > cursor) {
      checks.push({ fromVersion: t.fromVersion, seq: t.seq, digest: toBase64(t.oldStateDigest) });
      continue;
    }
    const mine = digestAt(db, t.seq, cursor);
    if (mine && !bytesEqual(mine, t.oldStateDigest)) mismatch ??= { fromVersion: t.fromVersion, seq: t.seq };
  }
  setMeta(db, K.rotationSeqs, JSON.stringify(seqs));
  setChecks(db, checks);
  return mismatch;
}

/** The rotating device's own transition: its seq, nothing to check. */
export function noteOwnRotation(db: DB, fromVersion: number, seq: number) {
  const seqs = json<Record<string, number>>(db, K.rotationSeqs, {});
  seqs[fromVersion] = seq;
  setMeta(db, K.rotationSeqs, JSON.stringify(seqs));
}

/** Runs the pending rotation checks whose seq the state has now passed:
 * the stream state is complete up to `upTo` (the next batch is later, or
 * the relay has nothing more). Returns the first mismatch. */
export function runDigestChecks(db: DB, upTo: number): DigestMismatch | null {
  const checks = getChecks(db);
  const due = checks.filter((c) => c.seq <= upTo);
  if (due.length === 0) return null;
  setChecks(
    db,
    checks.filter((c) => c.seq > upTo),
  );
  if (!stateKnown(db)) return null;
  const digest = getDigest(db);
  const bad = due.find((c) => !bytesEqual(fromBase64(c.digest), digest));
  return bad ? { fromVersion: bad.fromVersion, seq: bad.seq } : null;
}

// ---- head reports ----

/** What this device's head report claims about its state: its cursor and
 * digest, or (0, empty) when it doesn't know its state. */
export function headClaim(db: DB, cursor: number): { appliedSeq: number; stateDigest: Uint8Array } {
  return stateKnown(db) ? { appliedSeq: cursor, stateDigest: getDigest(db) } : { appliedSeq: 0, stateDigest: emptyDigest() };
}

/** Other devices whose (already verified) head report names a seq this
 * device has its digest for, with a different digest. */
export function divergentDevices(db: DB, heads: HeadReportWire[], selfId: string, cursor: number): string[] {
  const out: string[] = [];
  for (const h of heads) {
    if (h.deviceId === selfId || h.appliedSeq === 0) continue;
    const mine = digestAt(db, h.appliedSeq, cursor);
    if (mine && toBase64(mine) !== h.stateDigest) out.push(h.deviceId);
  }
  return out;
}
