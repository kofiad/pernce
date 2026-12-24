// SPDX-License-Identifier: AGPL-3.0-only
import { bytesToUuid, utf8Decode, utf8Encode, uuidToBytes } from "./bytes";

/** The one encoding for everything sync v2 signs, MACs, seals or hashes
 * (docs/sync-v2-plan.md 4.1):
 *
 *   enc(label, f1, f2, …) = the label and then each field, every one
 *                           written as u32 big-endian length || bytes
 *
 * - strings: UTF-8, NFC-normalized
 * - integers: 8 bytes, u64 big-endian (still length-prefixed)
 * - booleans: 1 byte, 0 or 1
 * - absent / empty: a zero-length field
 * - bytes (keys, hashes, MACs, nested encodings): as they are
 * - ids: the 16 raw bytes of the UUID (wrap them with `uuid()`)
 *
 * There is no JSON in anything signed. Parsers (`EncReader`) are strict
 * and callers re-encode what they parsed where it matters, so each value
 * has exactly one accepted encoding. */

/** A UUID field: encoded as its 16 raw bytes. */
export type UuidField = { uuid: string };
export const uuid = (id: string): UuidField => ({ uuid: id });

export type EncField = Uint8Array | string | number | boolean | null | undefined | UuidField;

function fieldBytes(f: EncField): Uint8Array {
  if (f === null || f === undefined) return new Uint8Array(0);
  if (f instanceof Uint8Array) return f;
  if (typeof f === "string") return utf8Encode(f.normalize("NFC"));
  if (typeof f === "boolean") return Uint8Array.of(f ? 1 : 0);
  if (typeof f === "number") {
    if (!Number.isSafeInteger(f) || f < 0) throw new Error(`Not a u64: ${f}`);
    const out = new Uint8Array(8);
    const view = new DataView(out.buffer);
    view.setUint32(0, Math.floor(f / 2 ** 32));
    view.setUint32(4, f >>> 0);
    return out;
  }
  return uuidToBytes(f.uuid);
}

/** enc(label, …fields) */
export const enc = (label: string, ...fields: EncField[]): Uint8Array => encList(label, fields);

/** The same encoding from an array, for messages with a field per row:
 * engines cap how many arguments a call can take (65,536 in Safari). */
export function encList(label: string, fields: readonly EncField[]): Uint8Array {
  const parts = [utf8Encode(label)];
  for (const f of fields) parts.push(fieldBytes(f));
  const out = new Uint8Array(parts.reduce((n, p) => n + 4 + p.length, 0));
  const view = new DataView(out.buffer);
  let o = 0;
  for (const p of parts) {
    view.setUint32(o, p.length);
    out.set(p, o + 4);
    o += 4 + p.length;
  }
  return out;
}

/** Reads an `enc()` message field by field. Every method throws on a
 * malformed message; `end()` throws if bytes are left over. */
export class EncReader {
  private o = 0;
  private readonly view: DataView;

  constructor(
    private readonly bytes: Uint8Array,
    label: string,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const got = this.bytesField();
    if (utf8Decode(got) !== label) throw new Error(`Expected a "${label}" message`);
  }

  /** True once every field has been read: lets a parser accept a message
   * written before a trailing field was added. */
  atEnd(): boolean {
    return this.o === this.bytes.length;
  }

  bytesField(): Uint8Array {
    if (this.o + 4 > this.bytes.length) throw new Error("Truncated message");
    const n = this.view.getUint32(this.o);
    if (this.o + 4 + n > this.bytes.length) throw new Error("Truncated message");
    const out = this.bytes.subarray(this.o + 4, this.o + 4 + n);
    this.o += 4 + n;
    return out;
  }

  /** Exactly `n` bytes. */
  fixed(n: number): Uint8Array {
    const b = this.bytesField();
    if (b.length !== n) throw new Error(`Expected ${n} bytes, got ${b.length}`);
    return b;
  }

  /** Empty, or exactly `n` bytes. */
  optionalFixed(n: number): Uint8Array | null {
    const b = this.bytesField();
    if (b.length === 0) return null;
    if (b.length !== n) throw new Error(`Expected ${n} bytes, got ${b.length}`);
    return b;
  }

  /** A UTF-8 string that must already be NFC. */
  string(): string {
    const s = utf8Decode(this.bytesField());
    if (s.normalize("NFC") !== s) throw new Error("String isn't NFC-normalized");
    return s;
  }

  optionalString(): string | null {
    const s = this.string();
    return s === "" ? null : s;
  }

  u64(): number {
    const b = this.fixed(8);
    const v = new DataView(b.buffer, b.byteOffset, 8);
    const hi = v.getUint32(0);
    if (hi >= 2 ** 21) throw new Error("Integer too large");
    return hi * 2 ** 32 + v.getUint32(4);
  }

  bool(): boolean {
    const b = this.fixed(1);
    if (b[0] > 1) throw new Error("Not a boolean");
    return b[0] === 1;
  }

  uuid(): string {
    return bytesToUuid(this.fixed(16));
  }

  optionalUuid(): string | null {
    const b = this.optionalFixed(16);
    return b ? bytesToUuid(b) : null;
  }

  /** A count, capped so a hostile message can't make the reader loop. */
  count(max: number): number {
    const n = this.u64();
    if (n > max) throw new Error(`Too many entries (${n} > ${max})`);
    return n;
  }

  end(): void {
    if (this.o !== this.bytes.length) throw new Error("Trailing bytes in message");
  }
}
