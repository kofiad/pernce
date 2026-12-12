// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { toHex } from "./bytes";
import { enc, EncReader, uuid } from "./enc";

test("enc: every field is length-prefixed, label first", () => {
  // label "ab", u64 1, true, empty, bytes 0xff, string "é" (NFC from e + U+0301)
  const bytes = enc("ab", 1, true, null, Uint8Array.of(0xff), "é");
  assert.equal(
    toHex(bytes),
    [
      "00000002" + "6162",
      "00000008" + "0000000000000001",
      "00000001" + "01",
      "00000000",
      "00000001" + "ff",
      "00000002" + "c3a9",
    ].join(""),
  );
  assert.equal(toHex(enc("x", uuid("00010203-0405-0607-0809-0a0b0c0d0e0f"))), "00000001" + "78" + "00000010" + "000102030405060708090a0b0c0d0e0f");
  assert.equal(toHex(enc("x", 2 ** 40 + 5)).slice(-16), "0000010000000005");
  assert.throws(() => enc("x", -1));
  assert.throws(() => enc("x", 1.5));
  assert.throws(() => enc("x", 2 ** 53));
});

test("enc: the reader takes back exactly what was written, and nothing else", () => {
  const id = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";
  const bytes = enc("lbl", 7, "name", false, uuid(id), null, Uint8Array.of(1, 2, 3));
  const r = new EncReader(bytes, "lbl");
  assert.equal(r.u64(), 7);
  assert.equal(r.string(), "name");
  assert.equal(r.bool(), false);
  assert.equal(r.uuid(), id);
  assert.equal(r.optionalUuid(), null);
  assert.deepEqual(r.fixed(3), Uint8Array.of(1, 2, 3));
  r.end();

  assert.throws(() => new EncReader(bytes, "other"));
  const truncated = new EncReader(bytes.subarray(0, bytes.length - 1), "lbl");
  for (let i = 0; i < 5; i++) truncated.bytesField();
  assert.throws(() => truncated.bytesField());
  const trailing = new EncReader(enc("lbl", 1, 2), "lbl");
  trailing.u64();
  assert.throws(() => trailing.end());
  // A non-NFC string, a boolean other than 0/1, a too-large count.
  assert.throws(() => new EncReader(enc("l", Uint8Array.of(0x65, 0xcc, 0x81)), "l").string());
  assert.throws(() => new EncReader(enc("l", Uint8Array.of(2)), "l").bool());
  assert.throws(() => new EncReader(enc("l", 9), "l").count(8));
  // A length that runs past the end.
  assert.throws(() => new EncReader(Uint8Array.of(0, 0, 0, 1, 0x6c, 0, 0, 0, 9, 1), "l").bytesField());
});
