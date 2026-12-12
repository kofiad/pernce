// SPDX-License-Identifier: AGPL-3.0-only
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import {
  batchAad,
  BUNDLE_AT_REST_AAD,
  bytesEqual,
  concatBytes,
  envelopeDataAad,
  envelopeDataPlaintext,
  envelopeSeedAad,
  handoffAad,
  isAcceptableEd25519PublicKey,
  isCanonicalEd25519Signature,
  parseBundle,
  parseEnvelopeData,
  parseHandoffDescriptor,
  parseRecoveryPlaintext,
  recoveryAad,
  recoveryDerivations,
  recoveryPlaintext,
  sealToKey,
  snapshotAad,
  unwrapRecovery,
  wrapRecovery,
  bundleSigMessage,
  encodeHandoffDescriptor,
  type Bundle,
  type HandoffDescriptor,
} from "@pernce/core";

/** Sync v2 cryptography on the device (docs/sync-v2-plan.md 4.1): Ed25519
 * and X25519 from @noble/curves, XChaCha20-Poly1305 from @noble/ciphers,
 * and the exact bytes from core (syncKeys.ts, syncBatch.ts). Pure
 * TypeScript, so it runs on Hermes, in browsers and under `pnpm test`.
 *
 * Random bytes come from a source the app sets (expo-crypto on phones,
 * WebCrypto on the web and in Node), so nothing here needs a global
 * `crypto.getRandomValues`. */

export type RandomSource = (length: number) => Uint8Array;

let random: RandomSource | null = null;

export function setRandomSource(source: RandomSource) {
  random = source;
}

export function randomBytes(length: number): Uint8Array {
  if (random) return random(length);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c?.getRandomValues) throw new Error("No random source for sync keys");
  return c.getRandomValues(new Uint8Array(length));
}

const NONCE_BYTES = 24;
const TAG_BYTES = 16;

// ---- Ed25519 ----

export type SignKey = { seed: Uint8Array; pub: Uint8Array };

export function signKeyFromSeed(seed: Uint8Array): SignKey {
  if (seed.length !== 32) throw new Error("An Ed25519 seed is 32 bytes");
  return { seed, pub: ed25519.getPublicKey(seed) };
}

export const newSignKey = () => signKeyFromSeed(randomBytes(32));

export const signEd25519 = (seed: Uint8Array, message: Uint8Array) => ed25519.sign(message, seed);

/** The one verifier every v2 check goes through: the public key must pass
 * core's registration checks, S must be canonical, and the signature is
 * checked cofactorless with strict encodings (zip215: false). */
export function verifyEd25519(sig: Uint8Array, message: Uint8Array, pub: Uint8Array): boolean {
  if (!isAcceptableEd25519PublicKey(pub) || !isCanonicalEd25519Signature(sig)) return false;
  try {
    return ed25519.verify(sig, message, pub, { zip215: false });
  } catch {
    return false;
  }
}

/** True if `seed` is the account signing key whose public half is
 * `accountPub` (checked whenever a seed is opened). */
export const seedMatchesAccount = (seed: Uint8Array, accountPub: Uint8Array) => seed.length === 32 && bytesEqual(ed25519.getPublicKey(seed), accountPub);

// ---- X25519 and sealTo ----

export type BoxKey = { secret: Uint8Array; pub: Uint8Array };

export function boxKeyFromSecret(secret: Uint8Array): BoxKey {
  if (secret.length !== 32) throw new Error("An X25519 key is 32 bytes");
  return { secret, pub: x25519.getPublicKey(secret) };
}

export const newBoxKey = () => boxKeyFromSecret(randomBytes(32));

function sharedSecret(secret: Uint8Array, pub: Uint8Array): Uint8Array {
  const ss = x25519.getSharedSecret(secret, pub);
  if (ss.every((b) => b === 0)) throw new Error("X25519 produced an all-zero secret");
  return ss;
}

/** E || nonce || XChaCha20-Poly1305(key, nonce, plaintext, aad), with the
 * key from a fresh ephemeral X25519 exchange (4.1). Anonymous: whoever
 * opens it can't tell who sealed it. */
export function sealTo(recipientPub: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Uint8Array {
  const e = newBoxKey();
  const key = sealToKey(sharedSecret(e.secret, recipientPub), e.pub, recipientPub);
  return concatBytes(e.pub, sealWithKey(key, plaintext, aad));
}

/** Null if it doesn't open (wrong key, wrong aad, tampered). */
export function openFrom(recipient: BoxKey, sealed: Uint8Array, aad: Uint8Array): Uint8Array | null {
  if (sealed.length < 32 + NONCE_BYTES + TAG_BYTES) return null;
  try {
    const ephemeralPub = sealed.subarray(0, 32);
    const key = sealToKey(sharedSecret(recipient.secret, ephemeralPub), ephemeralPub, recipient.pub);
    return openWithKey(key, sealed.subarray(32), aad);
  } catch {
    return null;
  }
}

// ---- symmetric sealing ----

/** nonce (24 random bytes) || XChaCha20-Poly1305(key, nonce, plaintext, aad) */
export function sealWithKey(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE_BYTES);
  return concatBytes(nonce, xchacha20poly1305(key, nonce, aad).encrypt(plaintext));
}

/** Null if it doesn't open. */
export function openWithKey(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Uint8Array | null {
  if (sealed.length < NONCE_BYTES + TAG_BYTES) return null;
  try {
    return xchacha20poly1305(key, sealed.subarray(0, NONCE_BYTES), aad).decrypt(sealed.subarray(NONCE_BYTES));
  } catch {
    return null;
  }
}

// ---- envelopes (4.1): data part to boxPub, seed part to adminPub ----

export type Envelope = { data: Uint8Array; seed: Uint8Array };

export function makeEnvelope(
  device: { id: string; boxPub: Uint8Array; adminPub: Uint8Array },
  keyVersion: number,
  bundleBytes: Uint8Array,
  bundleSig: Uint8Array,
  accountSeed: Uint8Array,
): Envelope {
  return {
    data: sealTo(device.boxPub, envelopeDataPlaintext(bundleBytes, bundleSig), envelopeDataAad(device.id, keyVersion)),
    seed: sealTo(device.adminPub, accountSeed, envelopeSeedAad(device.id, keyVersion)),
  };
}

export type OpenedBundle = { bundle: Bundle; bundleBytes: Uint8Array; bundleSig: Uint8Array };

/** Opens the data part and checks bundleSig against the account key the
 * device already trusts (the link tag, the transition chain or the
 * recovery wrap established it). Null on any failure: `sealTo` is
 * anonymous, so opening proves nothing by itself. */
export function openEnvelopeData(box: BoxKey, deviceId: string, keyVersion: number, data: Uint8Array, accountPub: Uint8Array): OpenedBundle | null {
  return checkEnvelopeData(openFrom(box, data, envelopeDataAad(deviceId, keyVersion)), keyVersion, accountPub);
}

/** The checks on an opened data part (the opening may happen in
 * WebCrypto): bundleSig under the trusted account key, and the version. */
export function checkEnvelopeData(plain: Uint8Array | null, keyVersion: number, accountPub: Uint8Array): OpenedBundle | null {
  if (!plain) return null;
  try {
    const { bundleBytes, bundleSig } = parseEnvelopeData(plain);
    if (!verifyEd25519(bundleSig, bundleSigMessage(bundleBytes), accountPub)) return null;
    const bundle = parseBundle(bundleBytes);
    if (bundle.keyVersion !== keyVersion) return null;
    return { bundle, bundleBytes, bundleSig };
  } catch {
    return null;
  }
}

/** Opens the seed part (a sensitive action) and checks it is the account
 * key. Null if it doesn't open or doesn't match (keys_untrusted). */
export function openEnvelopeSeed(admin: BoxKey, deviceId: string, keyVersion: number, sealedSeed: Uint8Array, accountPub: Uint8Array): Uint8Array | null {
  const seed = openFrom(admin, sealedSeed, envelopeSeedAad(deviceId, keyVersion));
  return seed && seedMatchesAccount(seed, accountPub) ? seed : null;
}

/** The seed sealed by the device to its own adminPub (first device,
 * recovery). */
export const sealOwnSeed = (deviceId: string, adminPub: Uint8Array, keyVersion: number, seed: Uint8Array) => sealTo(adminPub, seed, envelopeSeedAad(deviceId, keyVersion));

// ---- recovery (4.6) ----

export function recoveryKeys(recoveryKey: Uint8Array): { box: BoxKey; auth: Uint8Array } {
  const d = recoveryDerivations(recoveryKey);
  return { box: boxKeyFromSecret(d.boxSecret), auth: d.auth };
}

/** wrappedRecovery, made from the public values in the bundle only: no
 * device ever needs the recovery key itself to re-seal. */
export function wrapRecoveryBundle(bundle: Bundle, bundleBytes: Uint8Array, seed: Uint8Array): Uint8Array {
  const sealed = sealTo(bundle.recoveryPub, recoveryPlaintext(bundleBytes, seed), recoveryAad(bundle.keyVersion));
  return wrapRecovery(bundle.recoveryAuth, sealed);
}

export type RecoveredKeys = { bundle: Bundle; bundleBytes: Uint8Array; seed: Uint8Array };

/** MAC first, then open, then check the seed against the account key the
 * server reported, and the bundle's own recovery values. Null if any step
 * fails (a wrong key or a forged wrap look the same to the user). */
export function openRecoveryBundle(recoveryKey: Uint8Array, wrapped: Uint8Array, keyVersion: number, accountPub: Uint8Array): RecoveredKeys | null {
  const { box, auth } = recoveryKeys(recoveryKey);
  const sealed = unwrapRecovery(auth, wrapped);
  if (!sealed) return null;
  const plain = openFrom(box, sealed, recoveryAad(keyVersion));
  if (!plain) return null;
  try {
    const { bundleBytes, seed } = parseRecoveryPlaintext(plain);
    const bundle = parseBundle(bundleBytes);
    if (bundle.keyVersion !== keyVersion || !seedMatchesAccount(seed, accountPub)) return null;
    if (!bytesEqual(bundle.recoveryPub, box.pub) || !bytesEqual(bundle.recoveryAuth, auth)) return null;
    return { bundle, bundleBytes, seed };
  } catch {
    return null;
  }
}

// ---- batches, snapshots and handoffs (4.10, 4.11) ----

export function keyFor(bundle: Bundle, version: number): Uint8Array | null {
  return bundle.keyring.find((k) => k.version === version)?.dataKey ?? null;
}

export const sealBatch = (dataKey: Uint8Array, keyVersion: number, deviceId: string, plaintext: Uint8Array) => sealWithKey(dataKey, plaintext, batchAad(keyVersion, deviceId));

export const openBatch = (dataKey: Uint8Array, keyVersion: number, deviceId: string, ciphertext: Uint8Array) => openWithKey(dataKey, ciphertext, batchAad(keyVersion, deviceId));

export const sealSnapshot = (blobKey: Uint8Array, handoffId: string, snapshot: Uint8Array) => sealWithKey(blobKey, snapshot, snapshotAad(handoffId));

export const openSnapshot = (blobKey: Uint8Array, handoffId: string, blob: Uint8Array) => openWithKey(blobKey, blob, snapshotAad(handoffId));

export const sealHandoffDescriptor = (dataKey: Uint8Array, keyVersion: number, d: HandoffDescriptor) =>
  sealWithKey(dataKey, encodeHandoffDescriptor(d), handoffAad(keyVersion, d.handoffId, d.targetDeviceId));

/** Opens a descriptor addressed to this device under the current key, and
 * checks that it names the handoff and this device. */
export function openHandoffDescriptor(dataKey: Uint8Array, keyVersion: number, handoffId: string, deviceId: string, sealed: Uint8Array): HandoffDescriptor | null {
  const plain = openWithKey(dataKey, sealed, handoffAad(keyVersion, handoffId, deviceId));
  if (!plain) return null;
  try {
    const d = parseHandoffDescriptor(plain);
    return d.handoffId === handoffId && d.targetDeviceId === deviceId ? d : null;
  } catch {
    return null;
  }
}

// ---- the bundle at rest ----

export const sealBundleAtRest = (bundleKey: Uint8Array, bundleBytes: Uint8Array) => sealWithKey(bundleKey, bundleBytes, BUNDLE_AT_REST_AAD);

export const openBundleAtRestBytes = (bundleKey: Uint8Array, sealed: Uint8Array) => openWithKey(bundleKey, sealed, BUNDLE_AT_REST_AAD);

export function openBundleAtRest(bundleKey: Uint8Array, sealed: Uint8Array): Bundle | null {
  const plain = openWithKey(bundleKey, sealed, BUNDLE_AT_REST_AAD);
  if (!plain) return null;
  try {
    return parseBundle(plain);
  } catch {
    return null;
  }
}
