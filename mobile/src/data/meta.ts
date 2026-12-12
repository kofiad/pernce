// SPDX-License-Identifier: AGPL-3.0-only
import { eq } from "drizzle-orm";
import { formatHlc, hlcTooFarAhead, RELAY_LIMITS, tickHlc } from "@pernce/core";
import { meta } from "../db/schema";
import type { DB } from "./db";
import { newId } from "./ids";

/** Device-local settings (never synced). */
export function getMeta(db: DB, key: string): string | null {
  const row = db.select().from(meta).where(eq(meta.key, key)).get();
  return row?.value ?? null;
}

export function setMeta(db: DB, key: string, value: string | null) {
  if (value === null) {
    db.delete(meta).where(eq(meta.key, key)).run();
    return;
  }
  db.insert(meta).values({ key, value }).onConflictDoUpdate({ target: meta.key, set: { value } }).run();
}

/** A fresh HLC timestamp for a local write (core hlc.ts), persisted so the
 * clock never goes backwards across restarts. The node id is a random id
 * for this install. */
export function stamp(db: DB, nowMs: number = Date.now()): string {
  let node = getMeta(db, "hlc_node");
  if (!node) {
    node = newId().replace(/-/g, "").slice(0, 16);
    setMeta(db, "hlc_node", node);
  }
  const next = tickHlc(getMeta(db, "hlc_last"), node, nowMs);
  setMeta(db, "hlc_last", next);
  return next;
}

/** HLC receive: after applying a write from another device, move this
 * device's clock up to it, so every later local write sorts after it even
 * if this device's wall clock is behind.
 *
 * A remote HLC more than an hour ahead of this device's clock
 * (core maxHlcDriftMs) doesn't move it: the write is still stored by
 * last-writer-wins, but one device with a clock far in the future can't
 * drag every other device's clock, and with it every later rotation
 * cutoff, along (docs/sync-v2-plan.md 4.1). Returns false when ignored,
 * so the caller can report it.
 *
 * Every remote HLC, ignored or not, raises `hlc_max_seen`, so a rotation's
 * cutoff still covers it (rotationCutoff). */
export function observeHlc(db: DB, remote: string, nowMs: number = Date.now()): boolean {
  const seen = getMeta(db, "hlc_max_seen");
  if (!seen || remote > seen) setMeta(db, "hlc_max_seen", remote);
  if (hlcTooFarAhead(remote, nowMs)) return false;
  const last = getMeta(db, "hlc_last");
  if (!last || remote > last) setMeta(db, "hlc_last", remote);
  return true;
}

/** The cutoff for a rotation made right after a full pull
 * (docs/sync-v2-plan.md 4.5): at or above every HLC this device has made
 * or applied, so no honest record under the old key falls after it, even
 * one from a device whose clock runs ahead. Capped at the drift bound
 * (core maxHlcDriftMs), the most a transition's cutoff may run ahead of a
 * verifier's clock (SYNC_V2_LIMITS.cutoffAheadMs): a record further ahead
 * than that is left out, and devices drop it rather than stop syncing. */
export function rotationCutoff(db: DB, nowMs: number = Date.now()): string {
  const node = getMeta(db, "hlc_node") ?? "0";
  const own = getMeta(db, "hlc_last");
  const seen = getMeta(db, "hlc_max_seen");
  const highest = [own, seen].filter((h): h is string => !!h).sort().at(-1) ?? formatHlc({ wall: nowMs, counter: 0, node });
  const cap = formatHlc({ wall: nowMs + RELAY_LIMITS.maxHlcDriftMs, counter: 0, node });
  return highest > cap ? cap : highest;
}

/** created_at / updated_at for a new row. */
export function newRowStamps(db: DB) {
  return { createdAt: new Date().toISOString(), updatedAt: stamp(db), deleted: false };
}
