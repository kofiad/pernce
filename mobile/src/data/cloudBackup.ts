// SPDX-License-Identifier: AGPL-3.0-only
import { splitBackupFile } from "@pernce/core";
import { dataVersion, recordEncryptedBackup } from "./backupReminder";
import type { DB } from "./db";
import { getMeta, setMeta } from "./meta";

/** Automatic encrypted backups to the user's own cloud (iCloud on iOS, #35;
 * Google Drive on Android and the web, #36; docs/design M39–M40). The rules
 * live here, free of React Native, so they run in plain Node tests;
 * lib/cloudBackups.ts does the cloud side.
 *
 * Two generations (docs/whatsapp-research.md §7.4): `pernce-backup.bin` and
 * `pernce-backup.prev.bin`. The current file is copied to the previous one
 * before the new one is written, so a write that fails leaves one good
 * backup either way. */

export const CURRENT_BACKUP = "pernce-backup.bin";
export const PREVIOUS_BACKUP = "pernce-backup.prev.bin";

const HOUR_MS = 3_600_000;
/** "After changes, at most daily." */
export const BACKUP_EVERY_MS = 24 * HOUR_MS;
/** After a failure, how soon an automatic backup tries again. */
export const RETRY_AFTER_MS = HOUR_MS;

const K = {
  on: "cloud_backup_on",
  writtenAt: "cloud_backup_written_at",
  writtenHlc: "cloud_backup_written_hlc",
  goodAt: "cloud_backup_good_at",
  triedAt: "cloud_backup_tried_at",
  error: "cloud_backup_error",
  account: "cloud_backup_account",
} as const;

/** The failures worth naming (M39b), and the rest. */
export type CloudErrorKind = "signed_out" | "quota" | "unavailable" | "no_key" | "other";
export type CloudError = { kind: CloudErrorKind; message?: string; at: string };

/** The file store a backup goes to: the app's iCloud Drive container, or
 * its hidden `appDataFolder` in Google Drive. */
export interface CloudStore {
  exists(name: string): Promise<boolean>;
  read(name: string): Promise<Uint8Array>;
  write(name: string, bytes: Uint8Array): Promise<void>;
}

/** Automatic backups are on (the M39 toggle). */
export function cloudBackupsOn(db: DB): boolean {
  return getMeta(db, K.on) === "1";
}

export function setCloudBackupsOn(db: DB, on: boolean) {
  setMeta(db, K.on, on ? "1" : null);
}

/** Backups were set up here at least once (M39 rather than M39a). */
export function cloudBackupsSetUp(db: DB): boolean {
  return cloudBackupsOn(db) || getMeta(db, K.writtenAt) !== null;
}

export type CloudBackupStatus = {
  on: boolean;
  /** The last file written to the cloud folder (ISO), uploaded or not. */
  writtenAt: string | null;
  /** The last backup known to have reached the cloud (ISO). */
  goodAt: string | null;
  /** Written but not uploaded yet, with no error (offline, or iOS is slow). */
  waiting: boolean;
  error: CloudError | null;
  /** The Google account backups go to (Drive only), as last signed in. */
  account: string | null;
};

export function cloudBackupStatus(db: DB): CloudBackupStatus {
  const writtenAt = getMeta(db, K.writtenAt);
  const goodAt = getMeta(db, K.goodAt);
  const raw = getMeta(db, K.error);
  let error: CloudError | null = null;
  try {
    error = raw ? (JSON.parse(raw) as CloudError) : null;
  } catch {
    error = { kind: "other", at: new Date(0).toISOString() };
  }
  return {
    on: cloudBackupsOn(db),
    writtenAt,
    goodAt,
    waiting: !error && writtenAt !== null && writtenAt !== goodAt,
    error,
    account: getMeta(db, K.account),
  };
}

/** The Google account a sign-in returned, for "Where" on the Backups screen. */
export function recordCloudAccount(db: DB, email: string | null) {
  if (getMeta(db, K.account) !== email) setMeta(db, K.account, email);
}

/** Whole or part milliseconds since `iso`, or null when missing, unreadable
 * or in the future (the clock was changed): those count as long ago. */
function since(iso: string | null, now: Date): number | null {
  const ms = iso === null ? NaN : now.getTime() - new Date(iso).getTime();
  return ms >= 0 ? ms : null;
}

/** Whether an automatic backup should run now: on, and either never made,
 * or the data changed and a day has passed, or the last try failed an hour
 * or more ago. "Back up now" doesn't ask. */
export function cloudBackupDue(db: DB, now: Date = new Date()): boolean {
  if (!cloudBackupsOn(db)) return false;
  const tried = since(getMeta(db, K.triedAt), now);
  if (getMeta(db, K.error) !== null) return tried === null || tried >= RETRY_AFTER_MS;
  const written = getMeta(db, K.writtenAt);
  if (written === null) return true;
  if (getMeta(db, K.writtenHlc) === dataVersion(db)) return false;
  const age = since(written, now);
  return age === null || age >= BACKUP_EVERY_MS;
}

/** An attempt starts: stamps it, so a failure isn't retried at once. */
export function recordCloudAttempt(db: DB, now: Date = new Date()) {
  setMeta(db, K.triedAt, now.toISOString());
}

/** The file is in the cloud folder. `version` marks the data in it, taken
 * before it was built. Counts as an encrypted backup, so it clears the
 * backup reminder and shows as "Last backup" on Your data and Sync. */
export function recordCloudWritten(db: DB, version: string | null, now: Date = new Date()) {
  db.transaction((tx) => {
    setMeta(tx, K.writtenAt, now.toISOString());
    setMeta(tx, K.writtenHlc, version);
    setMeta(tx, K.error, null);
  });
  recordEncryptedBackup(db, version, now);
}

/** The written file is uploaded: iCloud says so, or the Drive upload
 * returned. */
export function recordCloudUploaded(db: DB) {
  const written = getMeta(db, K.writtenAt);
  if (written !== null && getMeta(db, K.goodAt) !== written) setMeta(db, K.goodAt, written);
}

export function recordCloudError(db: DB, kind: CloudErrorKind, message?: string, now: Date = new Date()) {
  const error: CloudError = { kind, at: now.toISOString(), ...(message ? { message } : {}) };
  setMeta(db, K.error, JSON.stringify(error));
}

/** Writes `bytes` as the new backup, keeping the one before it as the
 * previous generation. Copying first means that at every step one complete
 * backup is in place: the old current file until the new one is written. */
export async function writeGenerations(store: CloudStore, bytes: Uint8Array): Promise<void> {
  if (await store.exists(CURRENT_BACKUP)) {
    const old = await store.read(CURRENT_BACKUP);
    // A damaged current file is no better than the previous one: keep that.
    if (readableBackup(old)) await store.write(PREVIOUS_BACKUP, old);
  }
  await store.write(CURRENT_BACKUP, bytes);
}

/** A file that parses as a Pernce backup, with when it was made. */
export function readableBackup(bytes: Uint8Array): { createdAt: number } | null {
  try {
    return { createdAt: splitBackupFile(bytes).header.createdAt };
  } catch {
    return null;
  }
}

export type FoundBackup = { name: string; bytes: Uint8Array; createdAt: number };

/** The newest readable backup in the store, current first, then previous;
 * null when there is none. */
export async function findCloudBackup(store: CloudStore): Promise<FoundBackup | null> {
  for (const name of [CURRENT_BACKUP, PREVIOUS_BACKUP]) {
    if (!(await store.exists(name))) continue;
    const bytes = await store.read(name);
    const ok = readableBackup(bytes);
    if (ok) return { name, bytes, createdAt: ok.createdAt };
  }
  return null;
}

/** The error codes react-native-cloud-storage (iCloud and Google Drive) and
 * the pernce-icloud module give, as the kinds M39b names. A Drive request
 * without a token, or with one Google refused, is "signed out". */
export function classifyCloudError(e: unknown): { kind: CloudErrorKind; message?: string } {
  const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
  const message = e instanceof Error ? e.message : String(e);
  if (code === "ERR_QUOTA_EXCEEDED" || code === "quota" || /NSFileWriteOutOfSpaceError|out of space|quota/i.test(message)) {
    return { kind: "quota" };
  }
  if (code === "ERR_AUTHENTICATION_FAILED" || code === "ERR_ACCESS_TOKEN_MISSING" || code === "signed_out") return { kind: "signed_out" };
  if (code === "no_key") return { kind: "no_key" };
  if (code === "ERR_NETWORK_ERROR" || code === "ERR_RATE_LIMITED" || code === "ERR_DIRECTORY_NOT_FOUND" || code === "unavailable") {
    return { kind: "unavailable" };
  }
  return { kind: "other", message };
}
