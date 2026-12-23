// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { utf8Encode } from "./bytes";
import { enc } from "./enc";
import {
  BATCH_SIZE_BUCKETS,
  SEAL_OVERHEAD,
  batchHash,
  chainVerdict,
  effectiveCutoff,
  encodeBatch,
  encodeHandoffDescriptor,
  encodeRecord,
  encodeSnapshot,
  hlcTooFarAhead,
  packSnapshot,
  paddedSnapshotSize,
  parseBatch,
  parseHandoffDescriptor,
  parseRecord,
  parseSnapshot,
  recordWithinCutoff,
  RELAY_LIMITS,
  unpackSnapshot,
  ZERO_HASH,
  type RelayRecord,
} from "./syncBatch";
import { stateEntryOf } from "./syncDigest";

const A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";
const B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const hlc = (ms: number, c = 0) => `${String(ms).padStart(13, "0")}-${c.toString(16).padStart(4, "0")}-node`;
const live = (id: string, ms: number): RelayRecord => ({ collection: "transaction", id, hlc: hlc(ms), deleted: false, payload: utf8Encode(`{"id":"${id}"}`) });
const tomb = (id: string, ms: number): RelayRecord => ({ collection: "account", id, hlc: hlc(ms), deleted: true, payload: new Uint8Array(0) });

test("records: live rows and tombstones round-trip, and the rules hold", () => {
  for (const r of [live("t1", 1_790_000_000_000), tomb("a1", 1_790_000_000_001)]) assert.deepEqual(parseRecord(encodeRecord(r)), r);
  assert.throws(() => encodeRecord({ ...tomb("a", 1), payload: utf8Encode("{}") }));
  assert.throws(() => encodeRecord({ ...live("a", 1), payload: new Uint8Array(0) }));
  assert.throws(() => encodeRecord({ ...live("a", 1), collection: "secret" as never }));
  assert.throws(() => encodeRecord({ ...live("a", 1), hlc: "not-an-hlc" }));
});

test("batches: round-trip, and a batch holds 1 to 200 records", () => {
  const b = { deviceId: A, deviceSeq: 1, prevHash: ZERO_HASH, records: [live("t1", 1_790_000_000_000), tomb("a1", 1_790_000_000_001)] };
  assert.deepEqual(parseBatch(encodeBatch(b)), b);
  assert.throws(() => encodeBatch({ ...b, records: [] }));
  assert.throws(() => encodeBatch({ ...b, records: Array.from({ length: RELAY_LIMITS.batchRecords + 1 }, (_, i) => live(`t${i}`, 1_790_000_000_000)) }));
  assert.throws(() => encodeBatch({ ...b, deviceSeq: 0 }));
});

test("hash chains: extend, skip a retry, stop at a gap, a reorder, a replay or a fork", () => {
  const p1 = encodeBatch({ deviceId: A, deviceSeq: 1, prevHash: ZERO_HASH, records: [live("t1", 1)] });
  const h1 = batchHash(p1);
  const p2 = encodeBatch({ deviceId: A, deviceSeq: 2, prevHash: h1, records: [live("t2", 2)] });
  const h2 = batchHash(p2);
  const b1 = parseBatch(p1);
  const b2 = parseBatch(p2);

  assert.equal(chainVerdict(undefined, b1, h1), "apply");
  assert.equal(chainVerdict(undefined, b2, h2), "gap"); // first batch missing
  assert.equal(chainVerdict({ deviceSeq: 1, hash: h1 }, b2, h2), "apply");
  assert.equal(chainVerdict({ deviceSeq: 1, hash: h1 }, b1, h1), "skip"); // a retry
  assert.equal(chainVerdict({ deviceSeq: 2, hash: h2 }, b1, h1), "gap"); // an old batch replayed
  // A fork: another batch 2 with the right prevHash but different content still extends;
  // a second "batch 2" after the first one was applied doesn't.
  const fork = encodeBatch({ deviceId: A, deviceSeq: 2, prevHash: h1, records: [live("evil", 3)] });
  assert.equal(chainVerdict({ deviceSeq: 2, hash: h2 }, parseBatch(fork), batchHash(fork)), "gap");
  // A batch 2 whose prevHash doesn't match batch 1.
  const broken = encodeBatch({ deviceId: A, deviceSeq: 2, prevHash: new Uint8Array(32).fill(1), records: [live("t2", 2)] });
  assert.equal(chainVerdict({ deviceSeq: 1, hash: h1 }, parseBatch(broken), batchHash(broken)), "gap");
});

test("effective cutoff: the smallest cutoff from the record's version up wins", () => {
  // Rotations 1→2 at 100, 2→3 at 300 (inflated by a device later removed), 3→4 at 200.
  const cutoffs = new Map([
    [1, hlc(100)],
    [2, hlc(300)],
    [3, hlc(200)],
  ]);
  assert.equal(effectiveCutoff(4, 4, cutoffs), null);
  assert.equal(effectiveCutoff(3, 4, cutoffs), hlc(200));
  assert.equal(effectiveCutoff(2, 4, cutoffs), hlc(200)); // the inflated 300 doesn't widen it
  assert.equal(effectiveCutoff(1, 4, cutoffs), hlc(100));
  assert.ok(recordWithinCutoff(hlc(200), 2, 4, cutoffs));
  assert.ok(!recordWithinCutoff(hlc(250), 2, 4, cutoffs));
  assert.ok(recordWithinCutoff(hlc(999_999), 4, 4, cutoffs));
  assert.throws(() => effectiveCutoff(5, 4, cutoffs));
  assert.throws(() => effectiveCutoff(1, 4, new Map([[1, hlc(1)]])));
});

test("HLC drift: more than an hour ahead doesn't move the clock", () => {
  const now = 1_790_000_000_000;
  assert.equal(hlcTooFarAhead(hlc(now + RELAY_LIMITS.maxHlcDriftMs), now), false);
  assert.equal(hlcTooFarAhead(hlc(now + RELAY_LIMITS.maxHlcDriftMs + 1), now), true);
});

test("snapshots and handoff descriptors round-trip", () => {
  const h = new Uint8Array(randomBytes(32));
  const s = { seq: 42, chains: [{ deviceId: B, deviceSeq: 3, hash: h }, { deviceId: A, deviceSeq: 9, hash: h }], records: [live("t1", 5), tomb("a1", 6)], state: [stateEntryOf(tomb("a1", 6), 2), stateEntryOf(live("t1", 5), 1)] };
  const parsed = parseSnapshot(encodeSnapshot(s));
  assert.deepEqual(parsed.chains.map((c) => c.deviceId), [A, B]);
  assert.deepEqual(parsed.records, s.records);
  assert.deepEqual(parsed.state, s.state);
  assert.throws(() => encodeSnapshot({ ...s, chains: [s.chains[0], s.chains[0]] }));
  // State entries are sorted and unique, so a snapshot has one encoding.
  assert.throws(() => encodeSnapshot({ ...s, state: [s.state[1], s.state[0]] }), /sorted/);
  assert.throws(() => encodeSnapshot({ ...s, state: [s.state[0], s.state[0]] }), /sorted/);
  // A source without the whole stream says so, and vouches for no state.
  assert.equal(parseSnapshot(encodeSnapshot({ ...s, state: null })).state, null);

  const d = { handoffId: "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c", targetDeviceId: B, sourceDeviceId: A, seq: 42, blobHash: h, size: 1234, blobKey: h };
  assert.deepEqual(parseHandoffDescriptor(encodeHandoffDescriptor(d)), d);
  assert.throws(() => encodeHandoffDescriptor({ ...d, size: RELAY_LIMITS.handoffBytes + 1 }));
});

test("padding: sealed batches land on size buckets", () => {
  const sizes = new Set<number>();
  for (const n of [1, 3, 20, 120]) {
    const plain = encodeBatch({ deviceId: A, deviceSeq: 1, prevHash: ZERO_HASH, records: Array.from({ length: n }, (_, i) => live(`t${i}`, 1_790_000_000_000)) });
    const sealed = plain.length + SEAL_OVERHEAD;
    assert.ok(BATCH_SIZE_BUCKETS.includes(sealed), `${n} records: ${sealed}`);
    sizes.add(sealed);
    assert.equal(parseBatch(plain).records.length, n);
  }
  assert.ok(sizes.size < 4, "different edits share sizes");
  // Padding must be zeros (it's inside the seal and the hash anyway).
  const plain = encodeBatch({ deviceId: A, deviceSeq: 1, prevHash: ZERO_HASH, records: [live("t1", 1)] });
  const bad = Uint8Array.from(plain);
  bad[bad.length - 1] = 1;
  assert.throws(() => parseBatch(bad), /padding/);
});

test("packed snapshots round-trip, padded in eighths of a power of two", () => {
  const KiB = 1024;
  const MiB = 1024 * KiB;
  assert.equal(paddedSnapshotSize(1), 64 * KiB);
  assert.equal(paddedSnapshotSize(64 * KiB), 64 * KiB);
  assert.equal(paddedSnapshotSize(64 * KiB + 1), 72 * KiB);
  assert.equal(paddedSnapshotSize(8 * MiB + 1), 9 * MiB);
  assert.equal(paddedSnapshotSize(16 * MiB), 16 * MiB, "the relay's cap is itself a step");
  assert.equal(paddedSnapshotSize(16 * MiB + 1), 18 * MiB);
  for (const n of [1, 65_000, 65_400, 100_000, 1_000_000]) {
    const deflated = new Uint8Array(randomBytes(n));
    const packed = packSnapshot({ size: 5, deflated });
    const sealed = packed.length + SEAL_OVERHEAD;
    assert.equal(sealed, paddedSnapshotSize(sealed), `${n} bytes land on a step`);
    assert.deepEqual(unpackSnapshot(packed), { size: 5, deflated });
  }
  const packed = packSnapshot({ size: 5, deflated: new Uint8Array(10) });
  packed[packed.length - 1] = 1;
  assert.throws(() => unpackSnapshot(packed), /padding/);
  // A size over the cap is refused before anything is decompressed.
  const size = RELAY_LIMITS.snapshotBytes + 1;
  assert.throws(() => packSnapshot({ size, deflated: new Uint8Array(10) }), /size/);
  assert.throws(() => unpackSnapshot(enc("pernce-snapshot-pack-v1", size, new Uint8Array(10), null)), /size/);
});

test("a snapshot holds more records than a call can take arguments", () => {
  const records = Array.from({ length: 150_000 }, (_, i) => live(`t${i}`, 1));
  assert.equal(parseSnapshot(encodeSnapshot({ seq: 1, chains: [], records, state: null })).records.length, records.length);
});
