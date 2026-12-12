// SPDX-License-Identifier: AGPL-3.0-only
import { eq, min } from "drizzle-orm";
import { transactions } from "../db/schema";
import { getV2State } from "../sync/v2/store";
import type { DB } from "./db";
import { getMeta, setMeta } from "./meta";

/** When to suggest a backup (pernce_design.md, notification-panel): the data
 * is only on this device, there is enough of it to miss, and it has changed
 * since it was last exported. Kept in the device-local `meta` table. */

const K = { exportedAt: "backup_exported_at", exportedHlc: "backup_exported_hlc", snoozedAt: "backup_snoozed_at", encryptedAt: "encrypted_backup_last" } as const;

const DAY_MS = 86_400_000;
export const BACKUP_REMINDER_DAYS = 30;
export const BACKUP_SNOOZE_DAYS = 7;
export const BACKUP_MIN_TRANSACTIONS = 10;

/** Marks the data as it is now. Take it before the file is made: a change
 * made while the share sheet is open isn't in the file. */
export function dataVersion(db: DB): string | null {
  return getMeta(db, "hlc_last");
}

/** An export was started. Whether the file was kept can't be known. */
export function recordExportStarted(db: DB, version: string | null, now: Date = new Date()) {
  db.transaction((tx) => {
    setMeta(tx, K.exportedAt, now.toISOString());
    setMeta(tx, K.exportedHlc, version);
    setMeta(tx, K.snoozedAt, null);
  });
}

/** ISO time, or null if none was ever started here. */
export function lastExportStarted(db: DB): string | null {
  return getMeta(db, K.exportedAt);
}

/** An encrypted backup file was made (lib/encryptedBackups.ts). It counts
 * as an export, so it clears the reminder the same way, and records its own
 * timestamp for the Your data and Sync screens. `version` marks the data in
 * the file, taken before it was built. */
export function recordEncryptedBackup(db: DB, version: string | null, now: Date = new Date()) {
  db.transaction((tx) => {
    setMeta(tx, K.exportedAt, now.toISOString());
    setMeta(tx, K.exportedHlc, version);
    setMeta(tx, K.snoozedAt, null);
    setMeta(tx, K.encryptedAt, now.toISOString());
  });
}

/** ISO time of the last encrypted backup made here, or null. */
export function lastEncryptedBackup(db: DB): string | null {
  return getMeta(db, K.encryptedAt);
}

export function snoozeBackupReminder(db: DB, now: Date = new Date()) {
  setMeta(db, K.snoozedAt, now.toISOString());
}

/** Whole or part days since `iso`. Null if it's missing, unreadable or in
 * the future (the clock was changed), which then counts for nothing. */
function daysSince(iso: string | null, now: Date): number | null {
  const days = iso === null ? NaN : (now.getTime() - new Date(iso).getTime()) / DAY_MS;
  return days >= 0 ? days : null;
}

export function backupDue(db: DB, now: Date = new Date()): boolean {
  if (getV2State(db) === "on") return false;
  const snoozed = daysSince(getMeta(db, K.snoozedAt), now);
  if (snoozed !== null && snoozed < BACKUP_SNOOZE_DAYS) return false;

  const exportedAt = lastExportStarted(db);
  if (exportedAt !== null && getMeta(db, K.exportedHlc) === dataVersion(db)) return false;
  // An export dated in the future says nothing, so it's as if it never was.
  const sinceExport = daysSince(exportedAt, now);
  // Checked after every write, so the transactions are read only when the
  // answer depends on them.
  if (sinceExport !== null && sinceExport < BACKUP_REMINDER_DAYS) return false;

  const live = eq(transactions.deleted, false);
  const enough = db.select({ id: transactions.id }).from(transactions).where(live).limit(BACKUP_MIN_TRANSACTIONS).all();
  if (enough.length < BACKUP_MIN_TRANSACTIONS) return false;
  if (sinceExport !== null) return true;
  const first = db.select({ at: min(transactions.createdAt) }).from(transactions).where(live).get()?.at ?? null;
  const since = daysSince(first, now);
  return since !== null && since >= BACKUP_REMINDER_DAYS;
}
