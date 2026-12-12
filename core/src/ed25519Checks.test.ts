// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { test } from "node:test";
import { fromHex } from "./bytes";
import { ed25519PublicKeyProblem, isCanonicalEd25519Signature, SMALL_ORDER_ED25519_KEYS } from "./ed25519Checks";

const rawPub = (k: ReturnType<typeof generateKeyPairSync>["publicKey"]) => new Uint8Array(k.export({ format: "der", type: "spki" }).subarray(12));

test("ed25519 checks: real keys pass", () => {
  for (let i = 0; i < 50; i++) {
    const { publicKey } = generateKeyPairSync("ed25519");
    assert.equal(ed25519PublicKeyProblem(rawPub(publicKey)), null);
  }
});

test("ed25519 checks: the 8 small-order points are rejected, and OpenSSL agrees they are points", () => {
  for (const h of SMALL_ORDER_ED25519_KEYS) {
    const key = fromHex(h);
    assert.equal(ed25519PublicKeyProblem(key), "small_order", h);
    // OpenSSL imports them (they are valid encodings), so only our check stops them.
    assert.doesNotThrow(() => createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(key).toString("base64url") }, format: "jwk" }));
  }
});

test("ed25519 checks: non-canonical encodings and points off the curve are rejected", () => {
  const p = fromHex("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"); // y = p
  assert.equal(ed25519PublicKeyProblem(p), "non_canonical");
  assert.equal(ed25519PublicKeyProblem(fromHex("eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f")), "non_canonical"); // y = p + 1
  // y = 1 with the sign bit set: x = 0 can't be negative.
  assert.equal(ed25519PublicKeyProblem(fromHex("0100000000000000000000000000000000000000000000000000000000000080")), "non_canonical");
  assert.equal(ed25519PublicKeyProblem(fromHex("ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")), "non_canonical");
  assert.equal(ed25519PublicKeyProblem(new Uint8Array(31)), "length");
  // y = 2 isn't on the curve.
  assert.equal(ed25519PublicKeyProblem(fromHex("0200000000000000000000000000000000000000000000000000000000000000")), "not_on_curve");
  // Some random 32-byte strings aren't points: about half.
  let offCurve = 0;
  for (let i = 0; i < 200; i++) if (ed25519PublicKeyProblem(new Uint8Array(randomBytes(32))) === "not_on_curve") offCurve++;
  assert.ok(offCurve > 50 && offCurve < 150, String(offCurve));
});

test("ed25519 checks: S must be below the group order", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const sig = new Uint8Array(sign(null, Buffer.from("m"), privateKey));
  assert.ok(isCanonicalEd25519Signature(sig));
  const L = fromHex("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010"); // L, little-endian
  const atL = Uint8Array.from(sig);
  atL.set(L, 32);
  assert.equal(isCanonicalEd25519Signature(atL), false);
  const high = Uint8Array.from(sig);
  high[63] |= 0xe0;
  assert.equal(isCanonicalEd25519Signature(high), false);
  assert.equal(isCanonicalEd25519Signature(sig.subarray(0, 63)), false);
});
