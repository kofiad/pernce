// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify as nodeVerify, webcrypto } from "node:crypto";
import { test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  batchHash,
  bundleSigMessage,
  chainStart,
  encodeBatch,
  encodeBundle,
  encodeSnapshot,
  fromHex,
  parseBatch,
  parseSnapshot,
  SMALL_ORDER_ED25519_KEYS,
  toHex,
  utf8Encode,
  ZERO_HASH,
  type Bundle,
} from "@pernce/core";
import { VECTOR_HASHES, VECTOR_PUBLIC_KEYS, VECTOR_SEEDS, VECTOR_SIGNATURES, VECTOR_SIGNERS, vectorMessages } from "@pernce/core/syncVectors";
import {
  keyFor,
  makeEnvelope,
  newBoxKey,
  newSignKey,
  openBatch,
  openBundleAtRest,
  openEnvelopeData,
  openEnvelopeSeed,
  openFrom,
  openHandoffDescriptor,
  openRecoveryBundle,
  openSnapshot,
  randomBytes,
  recoveryKeys,
  sealBatch,
  sealBundleAtRest,
  sealHandoffDescriptor,
  sealSnapshot,
  sealTo,
  setRandomSource,
  signEd25519,
  signKeyFromSeed,
  verifyEd25519,
  wrapRecoveryBundle,
} from "./keys";

setRandomSource((n) => webcrypto.getRandomValues(new Uint8Array(n)));

const DEVICE = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const OTHER = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";

function makeBundle(keyVersion = 1, recoveryKey = randomBytes(32)): { bundle: Bundle; bundleBytes: Uint8Array; account: ReturnType<typeof newSignKey>; bundleSig: Uint8Array } {
  const account = newSignKey();
  const r = recoveryKeys(recoveryKey);
  const bundle: Bundle = {
    keyVersion,
    chainHead: chainStart(keyVersion, account.pub),
    recoveryPub: r.box.pub,
    recoveryAuth: r.auth,
    keyring: [{ version: keyVersion, cutoffHlc: null, dataKey: randomBytes(32) }],
  };
  const bundleBytes = encodeBundle(bundle);
  return { bundle, bundleBytes, account, bundleSig: signEd25519(account.seed, bundleSigMessage(bundleBytes)) };
}

test("keys: @noble derives the vector keys, hashes the vector messages and makes the pinned signatures", () => {
  const pub = Object.fromEntries(Object.entries(VECTOR_SEEDS).map(([k, s]) => [k, signKeyFromSeed(s).pub])) as Record<keyof typeof VECTOR_SEEDS, Uint8Array>;
  for (const [k, v] of Object.entries(VECTOR_PUBLIC_KEYS)) assert.equal(toHex(pub[k as keyof typeof pub]), v, k);
  const m = vectorMessages(pub);
  for (const [name, bytes] of Object.entries(m)) assert.equal(createHash("sha256").update(bytes).digest("hex"), VECTOR_HASHES[name], name);
  for (const [name, who] of Object.entries(VECTOR_SIGNERS)) {
    const sig = signEd25519(VECTOR_SEEDS[who], m[name]);
    assert.equal(toHex(sig), VECTOR_SIGNATURES[name as keyof typeof VECTOR_SIGNATURES], name);
    assert.ok(verifyEd25519(sig, m[name], pub[who]), name);
  }
});

test("keys: signatures are checked strictly", () => {
  const k = newSignKey();
  const msg = utf8Encode("hello");
  const sig = signEd25519(k.seed, msg);
  assert.ok(verifyEd25519(sig, msg, k.pub));
  assert.equal(verifyEd25519(sig, utf8Encode("hellO"), k.pub), false);
  assert.equal(verifyEd25519(sig, msg, newSignKey().pub), false);
  // OpenSSL agrees on an honest signature.
  const jwk = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(k.pub).toString("base64url") }, format: "jwk" });
  assert.ok(nodeVerify(null, msg, jwk, sig));
  // A non-canonical S (S + L) is rejected before the curve library sees it.
  const L = 2n ** 252n + 27742317777372353535851937790883648493n;
  let s = 0n;
  for (let i = 63; i >= 32; i--) s = (s << 8n) | BigInt(sig[i]);
  const sPlusL = s + L;
  if (sPlusL < 2n ** 256n) {
    const bad = Uint8Array.from(sig);
    let v = sPlusL;
    for (let i = 32; i < 64; i++) {
      bad[i] = Number(v & 255n);
      v >>= 8n;
    }
    assert.equal(verifyEd25519(bad, msg, k.pub), false);
  }
});

test("keys: Ed25519 edge cases, with each verifier's recorded answer", () => {
  // The identity key with the all-zero-point signature (R = identity, S = 0)
  // verifies under both equations for any message. Recorded answers:
  // @noble/curves (zip215: false) and OpenSSL accept or reject it as below;
  // our wrapper rejects it because the key is small-order, so clients and
  // the server (core's registration check) agree regardless.
  const identity = fromHex(SMALL_ORDER_ED25519_KEYS[0]);
  const zeroSig = new Uint8Array(64);
  zeroSig[0] = 1; // R = identity encoding, S = 0
  const msg = utf8Encode("anything");
  const nobleRaw = (() => {
    try {
      return ed25519.verify(zeroSig, msg, identity, { zip215: false });
    } catch {
      return false;
    }
  })();
  const opensslRaw = (() => {
    try {
      return nodeVerify(null, msg, createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(identity).toString("base64url") }, format: "jwk" }), zeroSig);
    } catch {
      return false;
    }
  })();
  assert.deepEqual({ nobleRaw, opensslRaw }, RECORDED_EDGE_ANSWERS.identityZeroSig);
  assert.equal(verifyEd25519(zeroSig, msg, identity), false);
  for (const h of SMALL_ORDER_ED25519_KEYS) assert.equal(verifyEd25519(zeroSig, msg, fromHex(h)), false, h);
});

/** What each library answers before our checks (docs/sync-v2-plan.md 4.1:
 * recorded, not required to match). */
const RECORDED_EDGE_ANSWERS = {
  identityZeroSig: { nobleRaw: false, opensslRaw: true },
};

test("keys: sealTo opens only for the recipient and the same aad", () => {
  const box = newBoxKey();
  const aad = utf8Encode("aad");
  const sealed = sealTo(box.pub, utf8Encode("secret"), aad);
  assert.deepEqual(openFrom(box, sealed, aad), utf8Encode("secret"));
  assert.equal(openFrom(box, sealed, utf8Encode("other")), null);
  assert.equal(openFrom(newBoxKey(), sealed, aad), null);
  const tampered = Uint8Array.from(sealed);
  tampered[tampered.length - 1] ^= 1;
  assert.equal(openFrom(box, tampered, aad), null);
  // A low-order recipient key gives an all-zero secret, which is refused.
  assert.throws(() => sealTo(new Uint8Array(32), utf8Encode("x"), aad));
});

test("keys: envelopes: the data part needs bundleSig under the trusted key, the seed part the admin key", () => {
  const { bundle, bundleBytes, bundleSig, account } = makeBundle();
  const box = newBoxKey();
  const admin = newBoxKey();
  const env = makeEnvelope({ id: DEVICE, boxPub: box.pub, adminPub: admin.pub }, 1, bundleBytes, bundleSig, account.seed);

  const opened = openEnvelopeData(box, DEVICE, 1, env.data, account.pub);
  assert.ok(opened);
  assert.deepEqual(opened.bundle, bundle);
  assert.equal(openEnvelopeData(box, OTHER, 1, env.data, account.pub), null); // another device's aad
  assert.equal(openEnvelopeData(box, DEVICE, 2, env.data, account.pub), null); // another version
  assert.equal(openEnvelopeData(admin, DEVICE, 1, env.data, account.pub), null); // the box key opens data, not admin

  // The box key can't open the seed part: the admin key is needed (D10).
  assert.equal(openEnvelopeSeed(box, DEVICE, 1, env.seed, account.pub), null);
  assert.deepEqual(openEnvelopeSeed(admin, DEVICE, 1, env.seed, account.pub), account.seed);

  // A forged data part (the server's own bundle, sealed to the device's
  // public key) paired with the genuine seed part: bundleSig fails.
  const forged = makeBundle();
  const forgedEnv = makeEnvelope({ id: DEVICE, boxPub: box.pub, adminPub: admin.pub }, 1, forged.bundleBytes, forged.bundleSig, forged.account.seed);
  assert.equal(openEnvelopeData(box, DEVICE, 1, forgedEnv.data, account.pub), null);
  // A seed that doesn't derive the account public key.
  assert.equal(openEnvelopeSeed(admin, DEVICE, 1, forgedEnv.seed, account.pub), null);
});

test("keys: recovery: the MAC comes first, and only the right key opens the wrap", () => {
  const recoveryKey = randomBytes(32);
  const { bundle, bundleBytes, account } = makeBundle(1, recoveryKey);
  const wrapped = wrapRecoveryBundle(bundle, bundleBytes, account.seed);
  const got = openRecoveryBundle(recoveryKey, wrapped, 1, account.pub);
  assert.ok(got);
  assert.deepEqual(got.seed, account.seed);
  assert.equal(openRecoveryBundle(randomBytes(32), wrapped, 1, account.pub), null);
  assert.equal(openRecoveryBundle(recoveryKey, wrapped, 1, newSignKey().pub), null); // seed doesn't match the reported key
  // A wrap the server forged with its own bundle sealed to recoveryPub, but
  // without recoveryAuth, fails the MAC.
  const evil = makeBundle();
  const forged = wrapRecoveryBundle({ ...evil.bundle, recoveryPub: bundle.recoveryPub }, evil.bundleBytes, evil.account.seed);
  assert.equal(openRecoveryBundle(recoveryKey, forged, 1, evil.account.pub), null);
});

test("keys: batches are bound to their key version and sender", () => {
  const { bundle } = makeBundle(3);
  const key = keyFor(bundle, 3)!;
  const plain = encodeBatch({ deviceId: DEVICE, deviceSeq: 1, prevHash: ZERO_HASH, records: [{ collection: "budget", id: "b1", hlc: "1790000000000-0000-n", deleted: false, payload: utf8Encode("{}") }] });
  const sealed = sealBatch(key, 3, DEVICE, plain);
  assert.deepEqual(parseBatch(openBatch(key, 3, DEVICE, sealed)!), parseBatch(plain));
  assert.equal(openBatch(key, 2, DEVICE, sealed), null); // relabelled version
  assert.equal(openBatch(key, 3, OTHER, sealed), null); // relabelled sender
  assert.equal(keyFor(bundle, 2), null);
  assert.deepEqual(batchHash(plain), batchHash(Uint8Array.from(plain)));
});

test("keys: handoffs: the descriptor opens under the current key for the named device only", () => {
  const { bundle } = makeBundle(2);
  const key = keyFor(bundle, 2)!;
  const handoffId = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c";
  const snapshot = encodeSnapshot({ seq: 7, chains: [], records: [], state: [] });
  const blobKey = randomBytes(32);
  const blob = sealSnapshot(blobKey, handoffId, snapshot);
  const d = { handoffId, targetDeviceId: DEVICE, sourceDeviceId: OTHER, seq: 7, blobHash: new Uint8Array(createHash("sha256").update(blob).digest()), size: blob.length, blobKey };
  const sealed = sealHandoffDescriptor(key, 2, d);
  const opened = openHandoffDescriptor(key, 2, handoffId, DEVICE, sealed);
  assert.deepEqual(opened, d);
  assert.equal(openHandoffDescriptor(key, 2, handoffId, OTHER, sealed), null);
  assert.equal(openHandoffDescriptor(randomBytes(32), 2, handoffId, DEVICE, sealed), null); // an old or forged key
  assert.equal(parseSnapshot(openSnapshot(blobKey, handoffId, blob)!).seq, 7);
  assert.equal(openSnapshot(blobKey, OTHER, blob), null);
});

test("keys: the bundle at rest opens only with the bundle key", () => {
  const { bundle, bundleBytes } = makeBundle();
  const bundleKey = randomBytes(32);
  const sealed = sealBundleAtRest(bundleKey, bundleBytes);
  assert.deepEqual(openBundleAtRest(bundleKey, sealed), bundle);
  assert.equal(openBundleAtRest(randomBytes(32), sealed), null);
});
