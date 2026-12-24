// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { deflateSync } from "fflate";
import { encodeSnapshot, packSnapshot, RELAY_LIMITS, SEAL_OVERHEAD, utf8Encode, type RelayRecord, type Snapshot } from "@pernce/core";
import { compressSnapshot, decompressSnapshot, HandoffTooBig } from "./snapshot";

const record = (i: number, payload: Uint8Array): RelayRecord => ({ collection: "transaction", id: `t${i}`, hlc: "1790000000000-0000-node", deleted: false, payload });
const snapshot = (records: RelayRecord[]): Snapshot => ({ seq: 7, chains: [], records, state: null });

test("a snapshot round-trips compressed", () => {
  const s = snapshot(Array.from({ length: 5000 }, (_, i) => record(i, utf8Encode(JSON.stringify({ amount: i, note: "Lunch" })))));
  const packed = compressSnapshot(s);
  assert.ok(packed.length < encodeSnapshot(s).length / 3);
  assert.deepEqual(decompressSnapshot(packed), s);
});

test("data that doesn't fit even compressed is refused", () => {
  const noise = Array.from({ length: 17 }, (_, i) => record(i, new Uint8Array(randomBytes(1024 * 1024))));
  assert.throws(() => compressSnapshot(snapshot(noise)), HandoffTooBig);
  const fits = compressSnapshot(snapshot(noise.slice(0, 15)));
  assert.ok(fits.length + SEAL_OVERHEAD <= RELAY_LIMITS.handoffBytes);
});

test("a stream that isn't the size it declares is refused", () => {
  const raw = encodeSnapshot(snapshot([record(1, utf8Encode("{}"))]));
  assert.throws(() => decompressSnapshot(packSnapshot({ size: raw.length - 1, deflated: deflateSync(raw) })), /larger/);
  assert.throws(() => decompressSnapshot(packSnapshot({ size: raw.length + 1, deflated: deflateSync(raw) })), /cut short/);
  // A bomb: 200 MiB of zeros in about 200 KiB, said to be 1,000 bytes.
  const bomb = deflateSync(new Uint8Array(200 * 1024 * 1024));
  assert.throws(() => decompressSnapshot(packSnapshot({ size: 1000, deflated: bomb })), /larger/);
});
