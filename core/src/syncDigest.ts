// SPDX-License-Identifier: AGPL-3.0-only
import { compareBytes, utf8Encode } from "./bytes";
import { enc, EncReader } from "./enc";
import { isSyncHlc, SYNC_COLLECTIONS, type SyncCollection } from "./sync";
import { hkdfSha256, sha256 } from "./sha256";
import type { RelayRecord } from "./syncBatch";

/** The state digest across senders (docs/sync-v2-plan.md 4.12, issue #40):
 * an LtHash16 over the *stream state*, the last-writer-wins resolution of
 * every record in the relay's batch stream up to a seq. It depends only on
 * which records are in that prefix, never on the order they arrived, so two
 * honest devices that applied the same prefix hold the same digest. Head
 * reports commit to it at a named seq, and each rotation commits to it at
 * the rotation's seq; a mismatch means a dropped batch, a rollback or a
 * divergence.
 *
 * The digest is 64 lanes of 16 bits (1024 bits, WhatsApp's LtHash16): the
 * lane-wise sum mod 2^16 of one 128-byte element per resolved record, so a
 * record replacing another is `digest + elem(new) - elem(old)`, and the
 * empty state is all zeros. Tombstones stay elements forever. */

export const STATE_DIGEST_BYTES = 128;

/** One resolved `(collection, id)` of the stream state. */
export type StateEntry = {
  collection: SyncCollection;
  id: string;
  hlc: string;
  /** the key version of the batch that carried the winning write */
  keyVersion: number;
  deleted: boolean;
  /** SHA-256 of the record's payload (of zero bytes for a tombstone) */
  payloadHash: Uint8Array;
};

export const stateEntryOf = (r: RelayRecord, keyVersion: number): StateEntry => ({
  collection: r.collection,
  id: r.id,
  hlc: r.hlc,
  keyVersion,
  deleted: r.deleted,
  payloadHash: sha256(r.payload),
});

function checkEntry(e: StateEntry) {
  if (!SYNC_COLLECTIONS.includes(e.collection)) throw new Error(`Unknown collection "${e.collection}"`);
  if (!e.id || e.id.length > 128) throw new Error("Bad state entry id");
  if (!isSyncHlc(e.hlc)) throw new Error("Bad state entry HLC");
  if (!Number.isSafeInteger(e.keyVersion) || e.keyVersion < 1) throw new Error("Bad state entry key version");
  if (e.payloadHash.length !== 32) throw new Error("Bad state entry payload hash");
}

export function encodeStateEntry(e: StateEntry): Uint8Array {
  checkEntry(e);
  return enc("pernce-state-elem-v1", e.collection, e.id, e.hlc, e.keyVersion, e.deleted, e.payloadHash);
}

export function parseStateEntry(bytes: Uint8Array): StateEntry {
  const r = new EncReader(bytes, "pernce-state-elem-v1");
  const e = { collection: r.string() as SyncCollection, id: r.string(), hlc: r.string(), keyVersion: r.u64(), deleted: r.bool(), payloadHash: r.fixed(32) };
  r.end();
  checkEntry(e);
  return e;
}

const ELEM_INFO = utf8Encode("pernce-state-elem-v1");

/** elem = HKDF-SHA256(encodeStateEntry(e), info "pernce-state-elem-v1"),
 * 128 bytes: a hash expanded to the digest's width with core's own SHA-256,
 * so every platform computes it with no dependency. */
export const stateElement = (e: StateEntry): Uint8Array => hkdfSha256(encodeStateEntry(e), new Uint8Array(0), ELEM_INFO, STATE_DIGEST_BYTES);

export const emptyDigest = () => new Uint8Array(STATE_DIGEST_BYTES);

function lanes(digest: Uint8Array, elem: Uint8Array, sign: 1 | -1): Uint8Array {
  if (digest.length !== STATE_DIGEST_BYTES || elem.length !== STATE_DIGEST_BYTES) throw new Error("A state digest is 128 bytes");
  const out = new Uint8Array(STATE_DIGEST_BYTES);
  for (let i = 0; i < STATE_DIGEST_BYTES; i += 2) {
    const lane = (((digest[i] << 8) | digest[i + 1]) + sign * ((elem[i] << 8) | elem[i + 1])) & 0xffff;
    out[i] = lane >> 8;
    out[i + 1] = lane & 0xff;
  }
  return out;
}

/** digest + elem, lane-wise mod 2^16 (lanes are big-endian u16). */
export const digestAdd = (digest: Uint8Array, elem: Uint8Array) => lanes(digest, elem, 1);
/** digest − elem, lane-wise mod 2^16. */
export const digestRemove = (digest: Uint8Array, elem: Uint8Array) => lanes(digest, elem, -1);

/** Last writer wins: the later HLC; on an equal HLC (which honest devices
 * never make), the larger encoding, so the choice is the same everywhere. */
export function laterEntry(a: StateEntry, b: StateEntry): StateEntry {
  if (a.hlc !== b.hlc) return a.hlc > b.hlc ? a : b;
  return compareBytes(encodeStateEntry(a), encodeStateEntry(b)) >= 0 ? a : b;
}

/** Applies one incoming entry to the digest, given the entry stored for
 * its `(collection, id)` (if any). Returns the new digest and the entry
 * that now holds the row, or null when the stored one still wins. */
export function applyStateEntry(digest: Uint8Array, stored: StateEntry | undefined, incoming: StateEntry): { digest: Uint8Array; winner: StateEntry } | null {
  if (!stored) return { digest: digestAdd(digest, stateElement(incoming)), winner: incoming };
  if (laterEntry(stored, incoming) === stored) return null;
  return { digest: digestAdd(digestRemove(digest, stateElement(stored)), stateElement(incoming)), winner: incoming };
}

/** The digest of a whole resolved state, from scratch (for a snapshot). */
export function digestOf(entries: Iterable<StateEntry>): Uint8Array {
  let d: Uint8Array = emptyDigest();
  for (const e of entries) d = digestAdd(d, stateElement(e));
  return d;
}

/** Entries in a snapshot are sorted by collection, then id, and unique. */
export function compareStateKeys(a: Pick<StateEntry, "collection" | "id">, b: Pick<StateEntry, "collection" | "id">): number {
  if (a.collection !== b.collection) return a.collection < b.collection ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A batch under `keyVersion` at relay position `seq` is acceptable only
 * if no rotation away from that version (or a later old one) happened at
 * or before `seq`: once a device rotates at seq S, the relay takes nothing
 * more under the old key, so an old-key batch numbered after S is one the
 * server made up or moved (4.12). `rotationSeqs` maps fromVersion to the
 * seq its transition commits to; versions the device never saw a
 * transition for (before it joined) can't be checked and pass. */
export function batchBeforeRotation(keyVersion: number, seq: number, rotationSeqs: ReadonlyMap<number, number>): boolean {
  const rotatedAt = rotationSeqs.get(keyVersion);
  return rotatedAt === undefined || seq <= rotatedAt;
}
