import { defaultDatabaseDirectory } from "expo-sqlite";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { CloudStorage, CloudStorageProvider, CloudStorageScope } from "react-native-cloud-storage";
import PernceICloud from "../../modules/pernce-icloud";
import { dataVersion } from "../data/backupReminder";
import { subscribeChanges, notifyChange } from "../data/changes";
import {
  CURRENT_BACKUP,
  classifyCloudError,
  cloudBackupDue,
  cloudBackupStatus,
  cloudBackupsOn,
  findCloudBackup,
  recordCloudAttempt,
  recordCloudError,
  recordCloudUploaded,
  recordCloudWritten,
  setCloudBackupsOn,
  writeGenerations,
  type CloudErrorKind,
  type CloudStore,
  type FoundBackup,
} from "../data/cloudBackup";
import { makeEncryptedBackup, restoreEncryptedBackup } from "../data/encryptedBackup";
import { db } from "../db/client";
import { directoryUri } from "../db/databaseName";
import { setBackgroundWork } from "./backgroundWork";
import { backupSource, keepRecoveryKey } from "./encryptedBackups";

/** Automatic encrypted backups to iCloud Drive (issue #35, M39–M40), in
 * every build. The rules are in data/cloudBackup.ts; this is the iOS side:
 * the app's iCloud container (react-native-cloud-storage, `app_data` scope,
 * so the files don't show in the Files app), and the local pernce-icloud
 * module for upload errors and device-backup exclusion. Android and the
 * web get Google Drive in #36; until then this is iOS only. */

export const cloudBackupsSupported = Platform.OS === "ios";

let cloud: CloudStorage | null = null;
const storage = () => (cloud ??= new CloudStorage(CloudStorageProvider.ICloud, { scope: CloudStorageScope.AppData }));

const store: CloudStore = {
  exists: (name) => storage().exists(name),
  read: (name) => storage().readFile(name, { format: "bytes" }),
  write: (name, bytes) => storage().writeFile(name, bytes, { mimeType: "application/octet-stream" }),
};

const coded = (code: CloudErrorKind) => Object.assign(new Error(code), { code });

let running: Promise<void> | null = null;

/** Makes a backup now ("Back up now", and the automatic ones). One at a
 * time: a second call while one runs joins it. Throws on failure, after
 * recording it for the Backups screen (M39b). */
export function backUpToCloud(): Promise<void> {
  return (running ??= backUp().finally(() => {
    running = null;
  }));
}

async function backUp() {
  if (!cloudBackupsSupported) throw new Error("iCloud backups are only on iPhone and iPad.");
  recordCloudAttempt(db);
  try {
    if (!(await storage().isCloudAvailable())) throw coded("signed_out");
    const source = await backupSource();
    if (!source) throw coded("no_key");
    // Mark the data before the file is built: a change made meanwhile isn't in it.
    const version = dataVersion(db);
    const file = makeEncryptedBackup(db, source.values, { syncMeta: source.syncMeta });
    await writeGenerations(store, file);
    recordCloudWritten(db, version);
  } catch (e) {
    const { kind, message } = classifyCloudError(e);
    recordCloudError(db, kind, message);
    notifyChange();
    throw e;
  }
  notifyChange();
  void refreshCloudStatus();
}

/** An automatic backup if one is due; never throws (a failure is recorded). */
export async function runDueCloudBackup(): Promise<void> {
  if (!cloudBackupsSupported || !cloudBackupDue(db)) return;
  await backUpToCloud().catch(() => {});
}

/** Asks iCloud whether the last backup has been uploaded, and records why
 * not (a full iCloud is only reported this way, after the write). */
export async function refreshCloudStatus(): Promise<void> {
  if (!cloudBackupsSupported || !PernceICloud) return;
  const before = cloudBackupStatus(db);
  if (!before.writtenAt) return;
  let state;
  try {
    state = await PernceICloud.uploadState(CURRENT_BACKUP);
  } catch {
    return;
  }
  if (state.state === "uploaded") {
    recordCloudUploaded(db);
  } else if (state.state === "unavailable") {
    if (before.on && before.error?.kind !== "signed_out") recordCloudError(db, "signed_out");
  } else if (state.error && before.error?.kind !== state.error) {
    recordCloudError(db, state.error, state.message ?? undefined);
  }
  const after = cloudBackupStatus(db);
  if (after.goodAt !== before.goodAt || after.error?.kind !== before.error?.kind) notifyChange();
}

/** Turns automatic backups on or off. While on, the database is left out of
 * the phone's own iCloud/Finder backup, so no plaintext copy sits there
 * (WhatsApp's advice; mobile/README.md, "Backups"). */
export async function setAutomaticBackups(on: boolean): Promise<void> {
  setCloudBackupsOn(db, on);
  notifyChange();
  await applyDeviceBackupExclusion();
  await setBackgroundWork("backup", on).catch(() => {});
}

async function applyDeviceBackupExclusion() {
  if (!cloudBackupsSupported || !PernceICloud) return;
  await PernceICloud.setExcludedFromBackup(directoryUri(defaultDatabaseDirectory), cloudBackupsOn(db)).catch(() => {});
}

/** A backup in iCloud, for a fresh install to restore (M40); null when there
 * is none, iCloud is signed out, or it can't be read. */
export async function findBackupInCloud(): Promise<FoundBackup | null> {
  if (!cloudBackupsSupported) return null;
  try {
    if (!(await storage().isCloudAvailable())) return null;
    return await findCloudBackup(store);
  } catch {
    return null;
  }
}

/** Restores a found backup on a fresh install. Keeps the recovery key's
 * public values and turns automatic backups on, so this device carries on
 * backing up to the same place with the same key. Throws a message fit to
 * show (wrong key, damaged). */
export async function restoreFromCloud(found: FoundBackup, recoveryKeyText: string) {
  const restored = restoreEncryptedBackup(db, found.bytes, recoveryKeyText);
  keepRecoveryKey(recoveryKeyText);
  await setAutomaticBackups(true);
  notifyChange();
  return restored;
}

/** How long after the last change an automatic backup is looked at. */
const SETTLE_MS = 60_000;

/** Runs automatic backups while the app is open (root layout, every build):
 * after changes once they settle, on going to the background, and on
 * coming back (which also checks the last upload). The background task
 * (lib/backgroundTask.ts) covers the rest. */
export function useCloudBackups() {
  useEffect(() => {
    if (!cloudBackupsSupported) return;
    void applyDeviceBackupExclusion();
    void setBackgroundWork("backup", cloudBackupsOn(db)).catch(() => {});
    void refreshCloudStatus().then(runDueCloudBackup);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeChanges(() => {
      if (!cloudBackupsOn(db)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void runDueCloudBackup(), SETTLE_MS);
    });
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") void runDueCloudBackup();
      if (state === "active") void refreshCloudStatus().then(runDueCloudBackup);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
      sub.remove();
    };
  }, []);
}
