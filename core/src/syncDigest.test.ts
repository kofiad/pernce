// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import { test } from "node:test";
import { utf8Encode } from "./bytes";
import type { RelayRecord } from "./syncBatch";
import {
  applyStateEntry,
  batchBeforeRotation,
  digestAdd,
  digestOf,
  digestRemove,
  emptyDigest,
  encodeStateEntry,
  laterEntry,
  parseStateEntry,
  STATE_DIGEST_BYTES,
  stateElement,
  stateEntryOf,
  type StateEntry,
} from "./syncDigest";

const hlc = (ms: number, c = 0, node = "node") => `${String(ms).padStart(13, "0")}-${c.toString(16).padStart(4, "0")}-${node}`;
const T0 = 1_790_000_000_000;
const live = (id: string, ms: number, body = id): RelayRecord => ({ collection: "transaction", id, hlc: hlc(ms), deleted: false, payload: utf8Encode(`{"note":"${body}"}`) });
const tomb = (id: string, ms: number): RelayRecord => ({ collection: "transaction", id, hlc: hlc(ms), deleted: true, payload: new Uint8Array(0) });

/** The stream state as a device keeps it: one entry per (collection, id). */
function resolve(records: [RelayRecord, number][]) {
  let digest = emptyDigest();
  const rows = new Map<string, StateEntry>();
  for (const [r, keyVersion] of records) {
    const key = `${r.collection}/${r.id}`;
    const next = applyStateEntry(digest, rows.get(key), stateEntryOf(r, keyVersion));
    if (!next) continue;
    digest = next.digest;
    rows.set(key, next.winner);
  }
  return { digest, rows };
}

test("element: HKDF-SHA256 of the entry's encoding, 128 bytes (checked against node:crypto)", () => {
  const e = stateEntryOf(live("t1", T0), 1);
  const ours = stateElement(e);
  assert.equal(ours.length, STATE_DIGEST_BYTES);
  const node = new Uint8Array(hkdfSync("sha256", encodeStateEntry(e), new Uint8Array(0), utf8Encode("pernce-state-elem-v1"), 128));
  assert.deepEqual(ours, node);
  assert.deepEqual(parseStateEntry(encodeStateEntry(e)), e);
  // Everything that makes the row's state changes the element.
  for (const other of [
    { ...e, hlc: hlc(T0 + 1) },
    { ...e, keyVersion: 2 },
    { ...e, deleted: true },
    stateEntryOf(live("t1", T0, "edited"), 1),
    { ...e, id: "t2" },
    { ...e, collection: "budget" as const },
  ]) {
    assert.notDeepEqual(stateElement(other), ours);
  }
});

test("LtHash: add then remove returns the prior digest; the empty state is zeros", () => {
  const a = stateElement(stateEntryOf(live("a", T0), 1));
  const b = stateElement(stateEntryOf(live("b", T0), 1));
  assert.deepEqual(emptyDigest(), new Uint8Array(128));
  const d = digestAdd(emptyDigest(), a);
  assert.deepEqual(digestRemove(digestAdd(d, b), b), d);
  assert.deepEqual(digestAdd(digestAdd(emptyDigest(), a), b), digestAdd(digestAdd(emptyDigest(), b), a));
  assert.deepEqual(digestRemove(d, a), emptyDigest());
  // Lanes wrap mod 2^16.
  const max = new Uint8Array(128).fill(0xff);
  assert.deepEqual(digestAdd(max, Uint8Array.from({ length: 128 }, (_, i) => (i % 2 ? 1 : 0))), emptyDigest());
});

test("stream state: any order of the same records gives the same digest", () => {
  const records: [RelayRecord, number][] = [
    [live("t1", T0), 1],
    [live("t1", T0 + 5, "edit"), 1],
    [live("t2", T0 + 1), 1],
    [tomb("t2", T0 + 9), 2],
    [live("t3", T0 + 3), 2],
    [live("t3", T0 + 2, "older"), 1],
  ];
  const forward = resolve(records);
  const backward = resolve([...records].reverse());
  const shuffled = resolve([records[3], records[0], records[5], records[2], records[4], records[1]]);
  assert.deepEqual(backward.digest, forward.digest);
  assert.deepEqual(shuffled.digest, forward.digest);
  // Incremental equals from scratch over the winners.
  assert.deepEqual(digestOf(forward.rows.values()), forward.digest);
  // The tombstone is still an element: deleting a row changes the digest.
  assert.notDeepEqual(resolve(records.slice(0, 3)).digest, resolve(records.slice(0, 4)).digest);
  // A replayed record changes nothing.
  assert.deepEqual(resolve([...records, records[1]]).digest, forward.digest);
});

test("two devices whose states differ by one row get different digests", () => {
  const shared: [RelayRecord, number][] = [
    [live("t1", T0), 1],
    [live("t2", T0 + 1), 1],
  ];
  const a = resolve(shared);
  const b = resolve([...shared, [live("t3", T0 + 2), 1]]);
  assert.notDeepEqual(a.digest, b.digest);
  // A row the two hold at different versions differs too.
  const c = resolve([shared[0], [live("t2", T0 + 1, "changed"), 1]]);
  assert.notDeepEqual(a.digest, c.digest);
});

test("last writer wins, and an equal HLC is settled the same way everywhere", () => {
  const older = stateEntryOf(live("t1", T0), 1);
  const newer = stateEntryOf(live("t1", T0 + 1), 1);
  assert.equal(laterEntry(older, newer), newer);
  assert.equal(laterEntry(newer, older), newer);
  const x = stateEntryOf(live("t1", T0, "x"), 1);
  const y = stateEntryOf(live("t1", T0, "y"), 1);
  assert.equal(laterEntry(x, y), laterEntry(y, x));
  assert.equal(applyStateEntry(emptyDigest(), newer, older), null);
});

test("old-key batches after their rotation's seq are refused", () => {
  const rotations = new Map([[1, 40], [2, 90]]);
  assert.ok(batchBeforeRotation(1, 40, rotations));
  assert.ok(!batchBeforeRotation(1, 41, rotations));
  assert.ok(batchBeforeRotation(2, 90, rotations));
  assert.ok(!batchBeforeRotation(2, 91, rotations));
  // The current version, and versions rotated before this device knew them.
  assert.ok(batchBeforeRotation(3, 500, rotations));
  assert.ok(batchBeforeRotation(1, 500, new Map()));
});
