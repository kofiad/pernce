// SPDX-License-Identifier: AGPL-3.0-only
import { defaultDatabaseDirectory } from "expo-sqlite";
import { router } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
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
  recordCloudAccount,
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
import { cloudBackupsSupported, cloudProvider } from "./cloudProvider";
import { backupSource, keepRestoredKeys, type passkeyOpener } from "./encryptedBackups";
import { googleReturn, googleSession, googleSignOut, googleTokenRefused } from "./googleAuth";
import { isSignInCancelled, type GoogleResume } from "./googleAuthShared";

/** Automatic encrypted backups to the user's own cloud, in every build. The
 * rules are in data/cloudBackup.ts; this is the cloud side (lib/cloudProvider.ts
 * picks it):
 *
 * - iOS (#35): the app's iCloud container (react-native-cloud-storage,
 *   `app_data` scope, so the files don't show in the Files app), and the
 *   local pernce-icloud module for upload errors and device-backup
 *   exclusion.
 * - Android and the web (#36): the app's hidden `appDataFolder` in the
 *   user's Google Drive (the same library's Drive client, plain fetch), with
 *   a token from Google sign-in (lib/googleAuth*.ts). A Drive write is the
 *   upload, so there is no "waiting to upload". Automatic backups never
 *   open a sign-in; when there is no session (on the web, an hour after the
 *   last one) they record "signed out" and the Backups screen asks. */

export { cloudBackupsSupported, cloudProvider };

let icloud: CloudStorage | null = null;
let drive: CloudStorage | null = null;
/** The Drive token for the backup or restore running now (driveSignIn). */
let driveToken: string | null = null;

function storage(): CloudStorage {
  if (cloudProvider === "gdrive") {
    return (drive ??= new CloudStorage(CloudStorageProvider.GoogleDrive, {
      scope: CloudStorageScope.AppData,
      accessToken: async () => driveToken ?? "",
    }));
  }
  return (icloud ??= new CloudStorage(CloudStorageProvider.ICloud, { scope: CloudStorageScope.AppData }));
}

const store: CloudStore = {
  exists: (name) => storage().exists(name),
  read: (name) => storage().readFile(name, { format: "bytes" }),
  write: (name, bytes) => storage().writeFile(name, bytes, { mimeType: "application/octet-stream" }),
};

const coded = (code: CloudErrorKind) => Object.assign(new Error(code), { code });

/** Gets a Drive token for what runs next, and records whose account it is.
 * `signIn` allows Google's sign-in (a button press), and says what to carry
 * on with if it leaves the page (the web); automatic backups never ask. */
async function driveSignIn(signIn?: GoogleResume) {
  const session = await googleSession(signIn);
  driveToken = session.token;
  if (session.email) recordCloudAccount(db, session.email);
}

/** The cloud is there to write to: signed in to iCloud, or a Drive token. */
async function ensureCloud(signIn?: GoogleResume) {
  if (cloudProvider === "gdrive") await driveSignIn(signIn);
  else if (!(await storage().isCloudAvailable())) throw coded("signed_out");
}

/** Drive refused the token: drop it, so the next try gets a new one. */
async function afterDriveError(e: unknown) {
  if (cloudProvider !== "gdrive" || !driveToken) return;
  if (classifyCloudError(e).kind === "signed_out") await googleTokenRefused(driveToken);
}

/** Turning backups on (M39a): signs in to Google Drive first, so closing
 * the sign-in leaves them off. False when it was closed. On the web this
 * leaves the page; coming back turns them on and backs up
 * (useCloudBackups). iCloud has nothing to sign in to. */
export async function signInForBackups(): Promise<boolean> {
  if (cloudProvider !== "gdrive") return true;
  try {
    await driveSignIn("turnOn");
    return true;
  } catch (e) {
    if (isSignInCancelled(e)) return false;
    throw e;
  }
}

let running: Promise<void> | null = null;

type Locks = { request<T>(name: string, fn: () => Promise<T>): Promise<T> };

/** One backup at a time across the browser's tabs too (Web Locks): two
 * tabs writing a Drive file that doesn't exist yet would each create one,
 * and Drive keeps both under the same name. Phones have one app. */
function acrossTabs<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : (navigator as { locks?: Locks }).locks;
  return locks ? locks.request("pernce-cloud-backup", fn) : fn();
}

/** Makes a backup now ("Back up now", and the automatic ones). One at a
 * time: a second call while one runs joins it. Throws on failure, after
 * recording it for the Backups screen (M39b); a sign-in the person closed
 * throws without recording anything. `signIn` (a button press) lets
 * Google Drive ask the person to sign in; on the web that leaves the page,
 * and the backup runs when it comes back (useCloudBackups). */
export function backUpToCloud({ signIn }: { signIn?: GoogleResume } = {}): Promise<void> {
  return (running ??= acrossTabs(() => backUp(signIn)).finally(() => {
    running = null;
  }));
}

async function backUp(signIn?: GoogleResume) {
  if (!cloudBackupsSupported) throw new Error("Automatic backups aren’t available here.");
  recordCloudAttempt(db);
  try {
    await ensureCloud(signIn);
    const source = await backupSource();
    if (!source) throw coded("no_key");
    // Mark the data before the file is built: a change made meanwhile isn't in it.
    const version = dataVersion(db);
    const file = makeEncryptedBackup(db, source.values, { syncMeta: source.syncMeta, passkey: source.passkey });
    await writeGenerations(store, file);
    recordCloudWritten(db, version);
    // Drive has it once the request returns; iCloud uploads later (refreshCloudStatus).
    if (cloudProvider === "gdrive") recordCloudUploaded(db);
  } catch (e) {
    if (isSignInCancelled(e)) throw e;
    await afterDriveError(e);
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
 * not (a full iCloud is only reported this way, after the write). Nothing
 * to ask for Drive. */
export async function refreshCloudStatus(): Promise<void> {
  if (cloudProvider !== "icloud" || !PernceICloud) return;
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

/** Turns automatic backups on or off. While on, on iOS, the database is
 * left out of the phone's own iCloud/Finder backup, so no plaintext copy
 * sits there (WhatsApp's advice; mobile/README.md, "Backups"). Android
 * leaves it out of its own backup always (plugins/withBackupRules.js). */
export async function setAutomaticBackups(on: boolean): Promise<void> {
  setCloudBackupsOn(db, on);
  notifyChange();
  await applyDeviceBackupExclusion();
  await setBackgroundWork("backup", on).catch(() => {});
}

async function applyDeviceBackupExclusion() {
  if (cloudProvider !== "icloud" || !PernceICloud) return;
  await PernceICloud.setExcludedFromBackup(directoryUri(defaultDatabaseDirectory), cloudBackupsOn(db)).catch(() => {});
}

/** A backup in iCloud, for a fresh install to restore (M40); null when there
 * is none, iCloud is signed out, or it can't be read. Looked for on its
 * own, before the welcome screen. */
export async function findBackupInCloud(): Promise<FoundBackup | null> {
  if (cloudProvider !== "icloud") return null;
  try {
    if (!(await storage().isCloudAvailable())) return null;
    return await findCloudBackup(store);
  } catch {
    return null;
  }
}

/** Turning on (M39h): a backup already in the cloud, which this device's
 * backups would replace; null when there is none or it can't be read. On
 * Google Drive, call it after the sign-in (it uses that token). */
export async function existingBackupForTurnOn(): Promise<FoundBackup | null> {
  if (cloudProvider === "icloud") return findBackupInCloud();
  if (cloudProvider !== "gdrive" || !driveToken) return null;
  try {
    return await findCloudBackup(store);
  } catch (e) {
    await afterDriveError(e);
    return null;
  }
}

/** On the web, turning on leaves for Google's sign-in; a backup found in
 * Drive on the way back waits here for the Backups screen (M39h). */
let existingOffer: FoundBackup | null = null;

/** The backup found on coming back from turning on, if any. */
export const existingOfferNow = (): FoundBackup | null => existingOffer;

/** The person answered it (M39h). */
export function clearExistingOffer() {
  if (!existingOffer) return;
  existingOffer = null;
  notifyChange();
}

/** "Restore from Google Drive" on the welcome screen (M40a): signs in, then
 * looks in the app's Drive folder. The backup is null when there is none
 * there; throws when the sign-in was closed (isSignInCancelled) or Drive
 * can't be read, with a message fit to show. */
export async function findBackupInDrive(): Promise<{ backup: FoundBackup | null; account: string | null }> {
  if (cloudProvider !== "gdrive") return { backup: null, account: null };
  await driveSignIn("restore");
  const account = cloudBackupStatus(db).account;
  let found: FoundBackup | null;
  try {
    found = await findCloudBackup(store);
  } catch (e) {
    await afterDriveError(e);
    throw e;
  }
  // None here: sign out, so trying again shows the account chooser.
  if (!found) await forgetGoogleAccount();
  return { backup: found, account };
}

async function forgetGoogleAccount() {
  await googleSignOut();
  driveToken = null;
  recordCloudAccount(db, null);
}

/** "Use another account" (M39c): signs out of Google, then signs in again,
 * which shows the account chooser, and backs up to the new account. */
export async function switchGoogleAccount(): Promise<void> {
  if (cloudProvider !== "gdrive") return;
  await forgetGoogleAccount();
  notifyChange();
  await backUpToCloud({ signIn: "backup" });
}

/** Restores a found backup on a fresh install, with the recovery key as
 * typed or the backup's passkey (passkeyOpener, #37). Keeps the keys'
 * public values and turns automatic backups on, so this device carries on
 * backing up to the same place with the same keys. Throws a message fit to
 * show (wrong key, damaged). */
export async function restoreFromCloud(found: FoundBackup, opener: string | Awaited<ReturnType<typeof passkeyOpener>>) {
  const restored = restoreEncryptedBackup(db, found.bytes, opener);
  keepRestoredKeys(opener, restored.recovery);
  await setAutomaticBackups(true);
  notifyChange();
  return restored;
}

/** Back from Google's sign-in page (the web): returns to the screen it was
 * asked from and does what was asked. "restore" is the welcome screen's
 * (onboarding). A sign-in the person refused just returns. */
async function resumeAfterGoogle() {
  const back = await googleReturn();
  if (!back || back.resume === "restore") return;
  if (back.path !== "/") router.replace(back.path as never);
  if (!back.ok) return;
  if (back.resume === "turnOn") {
    // Signed in now: a backup already in Drive is offered first (M39h).
    await driveSignIn().catch(() => {});
    const found = await existingBackupForTurnOn();
    if (found) {
      existingOffer = found;
      notifyChange();
      return;
    }
    await setAutomaticBackups(true);
  }
  await backUpToCloud({ signIn: "backup" }).catch(() => {});
}

/** How long after the last change an automatic backup is looked at. */
const SETTLE_MS = 60_000;

/** Runs automatic backups while the app is open (root layout, every build):
 * after changes once they settle, on going to the background, and on
 * coming back (which also checks the last iCloud upload). The background
 * task (lib/backgroundTask.ts) covers the rest on phones; the web backs up
 * only while a tab is open. */
export function useCloudBackups() {
  useEffect(() => {
    if (!cloudBackupsSupported) return;
    void applyDeviceBackupExclusion();
    void setBackgroundWork("backup", cloudBackupsOn(db)).catch(() => {});
    void refreshCloudStatus().then(runDueCloudBackup);
    void resumeAfterGoogle();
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
