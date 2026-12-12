// SPDX-License-Identifier: AGPL-3.0-only
/** The recovery key's text form (docs/sync-v2-plan.md 4.1): 32 random
 * bytes as 52 Crockford base32 characters in groups of four. It opens sync
 * recovery, and later the encrypted backups. Pure, tested in Node. */

const KEY_BYTES = 32;


/** Crockford base32: no I, L, O or U, so it reads back unambiguously. */
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 32 random bytes as 52 characters in groups of four, e.g. "7KQ2-…". */
export function formatRecoveryKey(key: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of key) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)!.join("-");
}

/** Accepts any case, spaces or dashes, and the usual look-alikes
 * (O for 0, I/L for 1). Null if it isn't a well-formed key. */
export function parseRecoveryKey(text: string): Uint8Array | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== Math.ceil((KEY_BYTES * 8) / 5)) return null;
  const out = new Uint8Array(KEY_BYTES);
  let bits = 0;
  let value = 0;
  let o = 0;
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      if (o < KEY_BYTES) out[o++] = (value >>> (bits - 8)) & 255;
      bits -= 8;
    }
  }
  return out;
}
