// SPDX-License-Identifier: AGPL-3.0-only
import { bytesEqual } from "./bytes";
import { enc, encList, EncReader, uuid, type EncField } from "./enc";
import { isSyncHlc, SYNC_COLLECTIONS, type SyncCollection } from "./sync";
import { sha256 } from "./sha256";
import { compareStateKeys, encodeStateEntry, parseStateEntry, type StateEntry } from "./syncDigest";

/** The relay's formats (docs/sync-v2-plan.md 4.10, 4.11): records inside
 * sealed batches, the per-sender hash chain, the effective cutoff on old
 * key versions, snapshots and handoff descriptors. Sealing (XChaCha20-
 * Poly1305) happens on the device; core gives the exact plaintext and AAD. */

export const RELAY_LIMITS = {
  /** bytes of one batch's ciphertext (nonce and tag included) */
  batchBytes: 64 * 1024,
  batchRecords: 200,
  /** batches per pull page */
  pullBatches: 200,
  batchTtlMs: 30 * 24 * 3_600_000,
  handoffChunkBytes: 512 * 1024,
  handoffBytes: 16 * 1024 * 1024,
  /** what a handoff's snapshot may decompress to */
  snapshotBytes: 128 * 1024 * 1024,
  /** an unfinished handoff blocks other sources for this long */
  handoffClaimMs: 10 * 60_000,
  handoffTtlMs: 7 * 24 * 3_600_000,
  /** kept batches plus handoffs, per account */
  storageBytes: 64 * 1024 * 1024,
  /** a remote HLC further ahead than this doesn't move the local clock */
  maxHlcDriftMs: 3_600_000,
  /** records a snapshot may hold */
  snapshotRecords: 1_000_000,
  /** senders in a chain map: every device ever in the account, bounded */
  chainSenders: 10_000,
} as const;

/** XChaCha20-Poly1305: 24-byte nonce, 16-byte tag. */
export const SEAL_OVERHEAD = 24 + 16;

export type RelayRecord = {
  collection: SyncCollection;
  id: string;
  hlc: string;
  deleted: boolean;
  /** UTF-8 JSON of the row; empty for a tombstone */
  payload: Uint8Array;
};

function checkRecord(r: RelayRecord): void {
  if (!SYNC_COLLECTIONS.includes(r.collection)) throw new Error(`Unknown collection "${r.collection}"`);
  if (!r.id || r.id.length > 128) throw new Error("Bad record id");
  if (!isSyncHlc(r.hlc)) throw new Error("Bad record HLC");
  if (r.deleted ? r.payload.length !== 0 : r.payload.length === 0) throw new Error("Tombstones have no payload; live rows have one");
}

export function encodeRecord(r: RelayRecord): Uint8Array {
  checkRecord(r);
  return enc("pernce-record-v2", r.collection, r.id, r.hlc, r.deleted, r.payload);
}

export function parseRecord(bytes: Uint8Array): RelayRecord {
  const rd = new EncReader(bytes, "pernce-record-v2");
  const r = { collection: rd.string() as SyncCollection, id: rd.string(), hlc: rd.string(), deleted: rd.bool(), payload: rd.bytesField() };
  rd.end();
  checkRecord(r);
  return r;
}

// ---------------------------------------------------------------------------
// Batches and hash chains

export type BatchPlaintext = {
  deviceId: string;
  /** from 1, per sending device */
  deviceSeq: number;
  /** batchHash of this device's previous batch; 32 zero bytes for the first */
  prevHash: Uint8Array;
  records: RelayRecord[];
};

export const ZERO_HASH = new Uint8Array(32);

/** Ciphertext sizes the relay may see (issue #40): a batch is padded up to
 * the smallest bucket that fits, so its size says little about the edit. */
export const BATCH_SIZE_BUCKETS = [1, 2, 4, 8, 16, 32, 64].map((k) => k * 1024);

/** The batch plaintext, padded (a trailing field of zeros, inside the seal
 * and the hash) so that its ciphertext lands on a size bucket. */
export function encodeBatch(b: BatchPlaintext): Uint8Array {
  if (b.deviceSeq < 1 || b.prevHash.length !== 32) throw new Error("Bad batch chain fields");
  if (b.records.length === 0 || b.records.length > RELAY_LIMITS.batchRecords) throw new Error("A batch holds 1 to 200 records");
  const fields = [uuid(b.deviceId), b.deviceSeq, b.prevHash, b.records.length, ...b.records.map(encodeRecord)] as const;
  const bare = enc("pernce-batch-v1", ...fields, null).length;
  const bucket = BATCH_SIZE_BUCKETS.find((size) => size - SEAL_OVERHEAD >= bare) ?? bare + SEAL_OVERHEAD;
  return enc("pernce-batch-v1", ...fields, new Uint8Array(bucket - SEAL_OVERHEAD - bare));
}

export function parseBatch(bytes: Uint8Array): BatchPlaintext {
  const r = new EncReader(bytes, "pernce-batch-v1");
  const deviceId = r.uuid();
  const deviceSeq = r.u64();
  const prevHash = r.fixed(32);
  const n = r.count(RELAY_LIMITS.batchRecords);
  const records: RelayRecord[] = [];
  for (let i = 0; i < n; i++) records.push(parseRecord(r.bytesField()));
  const padding = r.bytesField();
  r.end();
  if (padding.some((x) => x !== 0)) throw new Error("Bad batch padding");
  if (deviceSeq < 1 || n === 0) throw new Error("Bad batch");
  return { deviceId, deviceSeq, prevHash, records };
}

export const batchHash = (plaintext: Uint8Array) => sha256(plaintext);

export const batchAad = (keyVersion: number, deviceId: string) => enc("pernce-batch-aad-v1", keyVersion, uuid(deviceId));

/** The last batch applied from one sender. */
export type ChainLink = { deviceSeq: number; hash: Uint8Array };

export type ChainVerdict = "apply" | "skip" | "gap";

/** What to do with a sender's batch, given the last one applied from that
 * sender (undefined if none): extend the chain, skip a retry, or stop at
 * a gap, reorder, replay or fork. */
export function chainVerdict(last: ChainLink | undefined, batch: Pick<BatchPlaintext, "deviceSeq" | "prevHash">, hash: Uint8Array): ChainVerdict {
  const prev = last ?? { deviceSeq: 0, hash: ZERO_HASH };
  if (batch.deviceSeq === prev.deviceSeq + 1 && bytesEqual(batch.prevHash, prev.hash)) return "apply";
  if (last && batch.deviceSeq === last.deviceSeq && bytesEqual(hash, last.hash)) return "skip";
  return "gap";
}

// ---------------------------------------------------------------------------
// The effective cutoff on old key versions (4.1)

/** The smallest cutoff among the rotations from `version` up to
 * `currentVersion`, or null for the current version (no bound). `cutoffs`
 * maps each fromVersion to its transition's cutoffHlc. Throws if one is
 * missing: the device must hold every transition up to its version. */
export function effectiveCutoff(version: number, currentVersion: number, cutoffs: ReadonlyMap<number, string>): string | null {
  if (version > currentVersion) throw new Error("Key version is newer than this device's");
  let min: string | null = null;
  for (let v = version; v < currentVersion; v++) {
    const c = cutoffs.get(v);
    if (c === undefined) throw new Error(`No cutoff for key version ${v}`);
    if (min === null || c < min) min = c;
  }
  return min;
}

/** A record under key version `version` is acceptable only if dated at or
 * before that version's effective cutoff. */
export function recordWithinCutoff(hlc: string, version: number, currentVersion: number, cutoffs: ReadonlyMap<number, string>): boolean {
  const cutoff = effectiveCutoff(version, currentVersion, cutoffs);
  return cutoff === null || hlc <= cutoff;
}

/** True if a remote HLC's wall time is more than maxHlcDriftMs ahead of
 * the local clock: it is still stored by last-writer-wins, but doesn't
 * move this device's clock. */
export function hlcTooFarAhead(hlc: string, nowMs: number): boolean {
  return Number(hlc.slice(0, 13)) > nowMs + RELAY_LIMITS.maxHlcDriftMs;
}

// ---------------------------------------------------------------------------
// Snapshots and handoffs (4.11)

export type ChainMapEntry = { deviceId: string } & ChainLink;

export type Snapshot = {
  /** the seq the source had applied */
  seq: number;
  /** the source's per-sender chain state at seq, sorted by device id */
  chains: ChainMapEntry[];
  records: RelayRecord[];
  /** the source's stream state at seq (syncDigest.ts), sorted by
   * collection then id; null if the source doesn't hold the whole stream
   * (it joined by recovery after batches were pruned), in which case the
   * target can't vouch for its digest either */
  state: StateEntry[] | null;
};

/** The snapshot itself, before the device compresses it (packSnapshot). */
export function encodeSnapshot(s: Snapshot): Uint8Array {
  const chains = [...s.chains].sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0));
  for (let i = 1; i < chains.length; i++) if (chains[i].deviceId === chains[i - 1].deviceId) throw new Error("Duplicate sender in chain map");
  const state = s.state ?? [];
  for (let i = 1; i < state.length; i++) if (compareStateKeys(state[i - 1], state[i]) >= 0) throw new Error("State entries aren't sorted and unique");
  // One field per row, so no spreading: a long history has more rows than
  // a call can take arguments.
  const fields: EncField[] = [s.seq, chains.length];
  for (const c of chains) fields.push(uuid(c.deviceId), c.deviceSeq, c.hash);
  fields.push(s.records.length);
  for (const r of s.records) fields.push(encodeRecord(r));
  fields.push(s.state !== null, state.length);
  for (const e of state) fields.push(encodeStateEntry(e));
  return encList("pernce-snapshot-v3", fields);
}

export function parseSnapshot(bytes: Uint8Array): Snapshot {
  const r = new EncReader(bytes, "pernce-snapshot-v3");
  const seq = r.u64();
  const m = r.count(RELAY_LIMITS.chainSenders);
  const chains: ChainMapEntry[] = [];
  for (let i = 0; i < m; i++) {
    const c = { deviceId: r.uuid(), deviceSeq: r.u64(), hash: r.fixed(32) };
    if (i > 0 && c.deviceId <= chains[i - 1].deviceId) throw new Error("Chain map isn't sorted");
    chains.push(c);
  }
  const n = r.count(RELAY_LIMITS.snapshotRecords);
  const records: RelayRecord[] = [];
  for (let i = 0; i < n; i++) records.push(parseRecord(r.bytesField()));
  const complete = r.bool();
  const k = r.count(RELAY_LIMITS.snapshotRecords);
  if (!complete && k > 0) throw new Error("An incomplete snapshot carries no state");
  const state: StateEntry[] = [];
  for (let i = 0; i < k; i++) {
    const e = parseStateEntry(r.bytesField());
    if (i > 0 && compareStateKeys(state[i - 1], e) >= 0) throw new Error("State entries aren't sorted and unique");
    state.push(e);
  }
  r.end();
  return { seq, chains, records, state: complete ? state : null };
}

const PACK_LABEL = "pernce-snapshot-pack-v1";
const MIN_SEALED_SNAPSHOT = 64 * 1024;

/** The sealed size a snapshot is padded to: at least 64 KiB, then the next
 * eighth of a power of two (…, 8, 9, 10, … 16, 18, 20 MiB). The relay learns
 * the size only roughly, and padding adds at most an eighth. */
export function paddedSnapshotSize(sealed: number): number {
  if (sealed <= MIN_SEALED_SNAPSHOT) return MIN_SEALED_SNAPSHOT;
  let power = MIN_SEALED_SNAPSHOT;
  while (power * 2 < sealed) power *= 2;
  const step = power / 8;
  return Math.ceil(sealed / step) * step;
}

export type PackedSnapshot = {
  /** length of the encodeSnapshot bytes */
  size: number;
  /** those bytes, as a raw DEFLATE stream */
  deflated: Uint8Array;
};

/** What a handoff seals: the compressed snapshot, padded. Compressing is
 * the device's job (core has no dependencies). */
export function packSnapshot(p: PackedSnapshot): Uint8Array {
  if (p.size < 1 || p.size > RELAY_LIMITS.snapshotBytes) throw new Error("Bad snapshot size");
  const bare = enc(PACK_LABEL, p.size, p.deflated, null).length;
  return enc(PACK_LABEL, p.size, p.deflated, new Uint8Array(paddedSnapshotSize(bare + SEAL_OVERHEAD) - SEAL_OVERHEAD - bare));
}

/** Refuses a declared size above the cap. The reader must also stop
 * decompressing at `size`, since the stream may hold more. */
export function unpackSnapshot(bytes: Uint8Array): PackedSnapshot {
  const r = new EncReader(bytes, PACK_LABEL);
  const p = { size: r.u64(), deflated: r.bytesField() };
  const padding = r.bytesField();
  r.end();
  if (p.size < 1 || p.size > RELAY_LIMITS.snapshotBytes) throw new Error("Bad snapshot size");
  if (padding.some((x) => x !== 0)) throw new Error("Bad snapshot padding");
  return p;
}

export const snapshotAad = (handoffId: string) => enc("pernce-snapshot-aad-v1", uuid(handoffId));

export type HandoffDescriptor = {
  handoffId: string;
  targetDeviceId: string;
  sourceDeviceId: string;
  seq: number;
  /** SHA-256 of the whole blob (nonce, ciphertext and tag) */
  blobHash: Uint8Array;
  size: number;
  blobKey: Uint8Array;
};

export function encodeHandoffDescriptor(d: HandoffDescriptor): Uint8Array {
  if (d.blobHash.length !== 32 || d.blobKey.length !== 32) throw new Error("Bad handoff key sizes");
  if (d.size < 1 || d.size > RELAY_LIMITS.handoffBytes) throw new Error("Bad handoff size");
  return enc("pernce-handoff-v1", uuid(d.handoffId), uuid(d.targetDeviceId), uuid(d.sourceDeviceId), d.seq, d.blobHash, d.size, d.blobKey);
}

export function parseHandoffDescriptor(bytes: Uint8Array): HandoffDescriptor {
  const r = new EncReader(bytes, "pernce-handoff-v1");
  const d = { handoffId: r.uuid(), targetDeviceId: r.uuid(), sourceDeviceId: r.uuid(), seq: r.u64(), blobHash: r.fixed(32), size: r.u64(), blobKey: r.fixed(32) };
  r.end();
  if (d.size < 1 || d.size > RELAY_LIMITS.handoffBytes) throw new Error("Bad handoff size");
  return d;
}

/** Sealed under keyring[keyVersion], bound to the target (D15). */
export const handoffAad = (keyVersion: number, handoffId: string, targetDeviceId: string) => enc("pernce-handoff-aad-v1", keyVersion, uuid(handoffId), uuid(targetDeviceId));
