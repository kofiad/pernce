// SPDX-License-Identifier: AGPL-3.0-only
import { Platform } from "react-native";
import { exportBackup } from "../data/backup";
import { dataVersion, recordExportStarted } from "../data/backupReminder";
import { notifyChange } from "../data/changes";
import { db } from "../db/client";
import { shareTextFile, stampedName } from "./files";

/** A backup that was shared, but may not have been kept. `version` marks
 * the data it holds (taken before the file was made). */
export type SharedBackup = { version: string | null };

/** Shares the full JSON backup (a download on web).
 *
 * On the web the download counts as an export at once. On a phone the share
 * sheet resolves the same way whether the file was saved or the sheet was
 * dismissed, so this returns the backup for the owner to confirm
 * (confirmBackupSaved, pernce_design.md M05k/M25c); null when there's
 * nothing to ask. */
export async function shareBackup(): Promise<SharedBackup | null> {
  const version = dataVersion(db);
  await shareTextFile(stampedName("pernce-backup", "json"), JSON.stringify(exportBackup(db), null, 2), "application/json", "public.json");
  if (Platform.OS !== "web") return { version };
  confirmBackupSaved({ version });
  return null;
}

/** The owner says the shared file was kept: counts it as an export, which
 * clears the backup reminder. */
export function confirmBackupSaved({ version }: SharedBackup) {
  recordExportStarted(db, version);
  notifyChange();
}
