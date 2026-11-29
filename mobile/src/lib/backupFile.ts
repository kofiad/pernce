import { exportBackup } from "../data/backup";
import { db } from "../db/client";
import { shareTextFile, stampedName } from "./files";

/** Shares the full JSON backup (a download on web). */
export function shareBackup() {
  return shareTextFile(stampedName("pernce-backup", "json"), JSON.stringify(exportBackup(db), null, 2), "application/json", "public.json");
}
