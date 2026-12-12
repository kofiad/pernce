// SPDX-License-Identifier: AGPL-3.0-only
/** Shared sync basics: the kinds of synced rows, and the HLC form every
 * record carries (docs/sync.md). The v2 formats are in syncKeys.ts,
 * syncBatch.ts and syncWire.ts. Also the public FX rates' response shape. */

/** Kinds of synced rows. Since sync v2 they travel inside sealed batches,
 * so the server never sees them. */
export const SYNC_COLLECTIONS = [
  "account",
  "transaction",
  "budget",
  "category",
  "rate_override",
  "profile",
] as const;
export type SyncCollection = (typeof SYNC_COLLECTIONS)[number];

/** An HLC as records carry it: compared with a plain string compare (see
 * hlc.ts). The node id is limited to a safe alphabet so every HLC is plain
 * ASCII. */
const SYNC_HLC = /^\d{13}-[0-9a-f]{4}-[0-9A-Za-z_]{1,64}$/;

export function isSyncHlc(s: string): boolean {
  return SYNC_HLC.test(s);
}

/** True if `a` is a later write than `b`. */
export function hlcAfter(a: string, b: string): boolean {
  return a > b;
}

/** GET /api/fx: the server's daily rates, public and not user data.
 * Rates are 1 unit -> USD as decimal strings (the mobile app stores them as
 * TEXT); USD itself is left out. `updatedAt` is ISO, null if none yet. */
export type FxRatesResponse = {
  source: string;
  rates: Record<string, string>;
  updatedAt: string | null;
};
