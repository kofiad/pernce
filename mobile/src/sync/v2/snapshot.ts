// SPDX-License-Identifier: AGPL-3.0-only
import { Inflate, deflateSync } from "fflate";
import { encodeSnapshot, packSnapshot, paddedSnapshotSize, parseSnapshot, RELAY_LIMITS, SEAL_OVERHEAD, unpackSnapshot, type Snapshot } from "@pernce/core";

/** Compressing handoff snapshots (docs/sync-v2-plan.md 4.11): raw DEFLATE,
 * as in encrypted backups, then core's padding. */

/** This device's data doesn't fit in a handoff, even compressed. */
export class HandoffTooBig extends Error {
  constructor() {
    super("Handoff too big");
  }
}

/** The bytes a handoff seals. Throws HandoffTooBig over the relay's cap. */
export function compressSnapshot(s: Snapshot): Uint8Array {
  const raw = encodeSnapshot(s);
  if (raw.length > RELAY_LIMITS.snapshotBytes) throw new HandoffTooBig();
  const deflated = deflateSync(raw);
  if (paddedSnapshotSize(deflated.length + SEAL_OVERHEAD) > RELAY_LIMITS.handoffBytes) throw new HandoffTooBig();
  const packed = packSnapshot({ size: raw.length, deflated });
  if (packed.length + SEAL_OVERHEAD > RELAY_LIMITS.handoffBytes) throw new HandoffTooBig();
  return packed;
}

/** Compressed bytes read at a time. DEFLATE grows data at most about 1,032
 * times, so a hostile stream makes one step's output at most 16 MiB. */
const INFLATE_STEP = 16 * 1024;

/** Throws on anything malformed, and as soon as the stream gives more than
 * the size it declared (which unpackSnapshot caps). */
export function decompressSnapshot(bytes: Uint8Array): Snapshot {
  const { size, deflated } = unpackSnapshot(bytes);
  const raw = new Uint8Array(size);
  let length = 0;
  const inflate = new Inflate((chunk) => {
    if (length + chunk.length > size) throw new Error("Snapshot is larger than it says");
    raw.set(chunk, length);
    length += chunk.length;
  });
  for (let o = 0; o < deflated.length; o += INFLATE_STEP) {
    inflate.push(deflated.subarray(o, o + INFLATE_STEP), o + INFLATE_STEP >= deflated.length);
  }
  if (length !== size) throw new Error("Snapshot is cut short");
  return parseSnapshot(raw);
}
