// SPDX-License-Identifier: AGPL-3.0-only
/** Checks on Ed25519 public keys and signatures that every sync verifier
 * applies before it trusts one (docs/sync-v2-plan.md 4.1, "Ed25519: agree
 * where it matters"). Verifiers (OpenSSL in Node, Workers, browsers,
 * @noble/curves) differ on edge cases, so client and server both reject:
 *
 * - public keys that aren't canonically encoded (y ≥ p, or x = 0 with the
 *   sign bit set) or aren't on the curve;
 * - public keys of small order (the 8 torsion points);
 * - signatures whose S isn't below the group order L.
 *
 * Pure BigInt arithmetic, so the server needs no curve library. */

const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;

function mod(a: bigint): bigint {
  const r = a % P;
  return r < 0n ? r + P : r;
}

function pow(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = mod(result * b);
    b = mod(b * b);
    e >>= 1n;
  }
  return result;
}

const D = mod(-121665n * pow(121666n, P - 2n));

function littleEndian(bytes: Uint8Array): bigint {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

/** The canonical encodings of the 8 points of small order. With the
 * canonical-encoding check, these are the only small-order keys left. */
export const SMALL_ORDER_ED25519_KEYS = [
  "0100000000000000000000000000000000000000000000000000000000000000",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0000000000000000000000000000000000000000000000000000000000000080",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
] as const;

function hex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export type Ed25519KeyProblem = "length" | "non_canonical" | "not_on_curve" | "small_order";

/** Null if the key is acceptable, otherwise why not. */
export function ed25519PublicKeyProblem(key: Uint8Array): Ed25519KeyProblem | null {
  if (key.length !== 32) return "length";
  const sign = key[31] >> 7;
  const yBytes = Uint8Array.from(key);
  yBytes[31] &= 0x7f;
  const y = littleEndian(yBytes);
  if (y >= P) return "non_canonical";
  const yy = mod(y * y);
  const u = mod(yy - 1n);
  const v = mod(D * yy + 1n);
  if (u === 0n) {
    // x = 0: only the sign bit 0 is a valid encoding.
    if (sign === 1) return "non_canonical";
  } else {
    // RFC 8032 5.1.3: one exponentiation gives a candidate square root of
    // u/v; the point is on the curve if v·x² is u or -u.
    const v3 = mod(v * v * v);
    const x = mod(u * v3 * pow(mod(u * v3 * v3 * v), (P - 5n) / 8n));
    const vxx = mod(v * x * x);
    if (vxx !== u && vxx !== mod(-u)) return "not_on_curve";
  }
  if ((SMALL_ORDER_ED25519_KEYS as readonly string[]).includes(hex(key))) return "small_order";
  return null;
}

export function isAcceptableEd25519PublicKey(key: Uint8Array): boolean {
  return ed25519PublicKeyProblem(key) === null;
}

/** 64 bytes with S (the second half, little-endian) below L. */
export function isCanonicalEd25519Signature(sig: Uint8Array): boolean {
  return sig.length === 64 && littleEndian(sig.subarray(32)) < L;
}
