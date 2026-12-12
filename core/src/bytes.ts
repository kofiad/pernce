// SPDX-License-Identifier: AGPL-3.0-only
/** Byte helpers shared by the sync client and server: UTF-8, base64,
 * hex, UUIDs and comparisons. Pure TypeScript, because Hermes doesn't
 * promise TextEncoder/TextDecoder, and core has no runtime dependencies. */

export function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 0xd800 && c <= 0xdfff) throw new Error("Lone surrogate in string");
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

/** Strict: throws on anything that isn't well-formed UTF-8 (overlong
 * forms, surrogates, truncated sequences), so data parsed from the
 * network can't smuggle two spellings of the same string. */
export function utf8Decode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    let n: number;
    let c: number;
    let min: number;
    if (b < 0x80) [n, c, min] = [1, b, 0];
    else if (b >= 0xc2 && b < 0xe0) [n, c, min] = [2, b & 0x1f, 0x80];
    else if (b >= 0xe0 && b < 0xf0) [n, c, min] = [3, b & 0x0f, 0x800];
    else if (b >= 0xf0 && b < 0xf5) [n, c, min] = [4, b & 0x07, 0x10000];
    else throw new Error("Invalid UTF-8");
    if (i + n > bytes.length) throw new Error("Invalid UTF-8");
    for (let j = 1; j < n; j++) {
      const cont = bytes[i + j];
      if ((cont & 0xc0) !== 0x80) throw new Error("Invalid UTF-8");
      c = (c << 6) | (cont & 63);
    }
    if (c < min || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) throw new Error("Invalid UTF-8");
    out += String.fromCodePoint(c);
    i += n;
  }
  return out;
}

// ---- base64 (standard, padded) and base64url (unpadded) ----

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encode64(bytes: Uint8Array, alphabet: string, pad: boolean): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += alphabet[(n >> 18) & 63] + alphabet[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += alphabet[(n >> 6) & 63];
    else if (pad) out += "=";
    if (i + 2 < bytes.length) out += alphabet[n & 63];
    else if (pad) out += "=";
  }
  return out;
}

/** Canonical only: rejects stray characters and non-zero padding bits, so
 * each byte string has exactly one accepted spelling. */
function decode64(s: string, alphabet: string, padded: boolean): Uint8Array {
  let body = s;
  if (padded) {
    if (s.length % 4 !== 0) throw new Error("Invalid base64");
    body = s.replace(/={1,2}$/, "");
  } else if (s.includes("=")) throw new Error("Invalid base64");
  if (body.length % 4 === 1) throw new Error("Invalid base64");
  const out = new Uint8Array(Math.floor((body.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let o = 0;
  for (const ch of body) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error("Invalid base64");
    value = ((value << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      out[o++] = (value >> (bits - 8)) & 255;
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) throw new Error("Invalid base64");
  return out;
}

export const toBase64 = (bytes: Uint8Array) => encode64(bytes, B64, true);
export const fromBase64 = (s: string) => decode64(s, B64, true);
export const toBase64Url = (bytes: Uint8Array) => encode64(bytes, B64URL, false);
export const fromBase64Url = (s: string) => decode64(s, B64URL, false);

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function fromHex(s: string): Uint8Array {
  if (s.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(s)) throw new Error("Invalid hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// ---- UUIDs: the 16 raw bytes in everything signed ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(s: string): boolean {
  return UUID.test(s);
}

/** Lower-case UUIDs only, so one id has one spelling. */
export function uuidToBytes(id: string): Uint8Array {
  if (!UUID.test(id)) throw new Error(`Not a lower-case UUID: ${id}`);
  return fromHex(id.replace(/-/g, ""));
}

export function bytesToUuid(b: Uint8Array): string {
  if (b.length !== 16) throw new Error("A UUID is 16 bytes");
  const h = toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A random version-4 UUID from 16 random bytes. */
export function uuidFromRandom(random: Uint8Array): string {
  if (random.length !== 16) throw new Error("Need 16 random bytes");
  const b = Uint8Array.from(random);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return bytesToUuid(b);
}

// ---- comparisons and joins ----

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Time depends only on the length, not on where the bytes differ (for
 * MACs and tags). */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Byte-wise order, as `memcmp`. */
export function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
