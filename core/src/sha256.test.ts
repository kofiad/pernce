// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { test } from "node:test";
import { fromBase64, fromBase64Url, fromHex, toBase64, toBase64Url, toHex, utf8Decode, utf8Encode, uuidFromRandom, bytesToUuid, uuidToBytes } from "./bytes";
import { hkdfSha256, hmacSha256, sha256 } from "./sha256";

test("sha256: matches node:crypto at every padding boundary", () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 70_000]) {
    const data = randomBytes(n);
    assert.equal(toHex(sha256(data)), createHash("sha256").update(data).digest("hex"), `length ${n}`);
  }
  assert.equal(toHex(sha256(utf8Encode("abc"))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("sha256: HMAC and HKDF match node:crypto, including long keys and empty salts", () => {
  for (const keyLen of [0, 16, 32, 64, 65, 200]) {
    const key = randomBytes(keyLen);
    const msg = randomBytes(77);
    assert.equal(toHex(hmacSha256(key, msg)), createHmac("sha256", key).update(msg).digest("hex"));
  }
  for (const [saltLen, len] of [[0, 32], [16, 32], [32, 80], [0, 255 * 32]]) {
    const ikm = randomBytes(32);
    const salt = randomBytes(saltLen);
    const info = utf8Encode("pernce-test");
    assert.equal(toHex(hkdfSha256(ikm, salt, info, len)), Buffer.from(hkdfSync("sha256", ikm, salt, info, len)).toString("hex"));
  }
  assert.throws(() => hkdfSha256(new Uint8Array(32), new Uint8Array(0), new Uint8Array(0), 255 * 32 + 1));
});

test("bytes: UTF-8 is strict both ways", () => {
  for (const s of ["", "abc", "é", "€", "𝄞", "Chrome on Mac — 日本"]) {
    assert.deepEqual(utf8Encode(s), new Uint8Array(Buffer.from(s, "utf8")));
    assert.equal(utf8Decode(utf8Encode(s)), s);
  }
  for (const bad of [[0xc0, 0x80], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x82], [0x80], [0xff]]) {
    assert.throws(() => utf8Decode(Uint8Array.from(bad)), String(bad));
  }
  assert.throws(() => utf8Encode("\ud800"));
});

test("bytes: base64 and base64url round-trip and accept one spelling only", () => {
  for (let n = 0; n < 40; n++) {
    const b = new Uint8Array(randomBytes(n));
    assert.equal(toBase64(b), Buffer.from(b).toString("base64"));
    assert.equal(toBase64Url(b), Buffer.from(b).toString("base64url"));
    assert.deepEqual(fromBase64(toBase64(b)), b);
    assert.deepEqual(fromBase64Url(toBase64Url(b)), b);
  }
  for (const bad of ["A", "AB=", "AB==A", "QR==", "QQ=A", "Q Q==", "Q-==", "QQ"]) assert.throws(() => fromBase64(bad), bad);
  for (const bad of ["QR", "QQ==", "Q+", "A"]) assert.throws(() => fromBase64Url(bad), bad);
  assert.throws(() => fromHex("abc"));
});

test("bytes: UUIDs are lower-case, 16 bytes, version 4", () => {
  const id = uuidFromRandom(new Uint8Array(randomBytes(16)));
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(bytesToUuid(uuidToBytes(id)), id);
  assert.throws(() => uuidToBytes(id.toUpperCase()));
  assert.deepEqual(uuidToBytes("00010203-0405-0607-0809-0a0b0c0d0e0f"), fromHex("000102030405060708090a0b0c0d0e0f"));
});
