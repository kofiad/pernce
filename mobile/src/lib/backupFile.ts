import { exportBackup } from "../data/backup";
import { dataVersion, recordExportStarted } from "../data/backupReminder";
import { notifyChange } from "../data/changes";
import { db } from "../db/client";
import { shareTextFile, stampedName } from "./files";

/** Shares the full JSON backup (a download on web). */
export async function shareBackup() {
  const version = dataVersion(db);
  await shareTextFile(stampedName("pernce-backup", "json"), JSON.stringify(exportBackup(db), null, 2), "application/json", "public.json");
  recordExportStarted(db, version);
  notifyChange();
}
