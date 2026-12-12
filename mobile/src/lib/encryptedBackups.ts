import * as ExpoCrypto from "expo-crypto";
import { fromBase64, toBase64 } from "@pernce/core";
import { dataVersion, lastEncryptedBackup as lastEncryptedBackupRow, recordEncryptedBackup } from "../data/backupReminder";
import { notifyChange } from "../data/changes";
import {
  backupPasskeyOf,
  makeEncryptedBackup,
  passkeyValuesOf,
  recoveryValuesOf,
  restoreEncryptedBackup,
  type BackupOpener,
  type PasskeyValues,
  type RecoveryValues,
} from "../data/encryptedBackup";
import { getMeta, setMeta } from "../data/meta";
import { db } from "../db/client";
import { setRandomSource } from "../sync/keys";
import { formatRecoveryKey, parseRecoveryKey } from "../sync/recoveryKey";
import { pickBinaryFile, shareBinaryFile, stampedName } from "./files";
import { addPasskey, passkeysAvailable, unlockPasskey } from "./passkeys";
import { syncApp, syncEnabled } from "./syncFeature";

/** Encrypted backup files (issue #34, docs/design M25d/M25e), in every
 * build. The file is sealed to the recovery key's public values: a linked
 * sync account's (so one key opens both), or else this device's own, made
 * the first time and shown once. */

// Random bytes from the platform; the store build never loads the sync wiring.
setRandomSource((n) => ExpoCrypto.getRandomBytes(n));

const OWN_VALUES = "backup_recovery_values";
/** The passkey's public values (#37), when one protects this device's backups. */
const PASSKEY_VALUES = "backup_passkey";

type Source = { values: RecoveryValues; syncMeta: string | null; passkey: PasskeyValues | null };

/** What a backup is sealed to, or null until a recovery key is made. */
export async function backupSource(): Promise<Source | null> {
  if (syncEnabled) {
    const fromSync = await syncApp().syncBackupSource();
    if (fromSync) return { ...fromSync, passkey: backupPasskey() };
  }
  const own = getMeta(db, OWN_VALUES);
  if (!own) return null;
  const v = JSON.parse(own) as { pub: string; auth: string };
  return { values: { recoveryPub: fromBase64(v.pub), recoveryAuth: fromBase64(v.auth) }, syncMeta: null, passkey: backupPasskey() };
}

/** The passkey that protects this device's backups, or null (M39e). */
export function backupPasskey(): PasskeyValues | null {
  const raw = getMeta(db, PASSKEY_VALUES);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { id: string; salt: string; pub: string; auth: string };
    return { credentialId: fromBase64(v.id), prfSalt: fromBase64(v.salt), pub: fromBase64(v.pub), auth: fromBase64(v.auth) };
  } catch {
    // Unreadable values: backups go on, protected by the recovery key alone.
    return null;
  }
}

function keepPasskey(v: PasskeyValues | null) {
  setMeta(db, PASSKEY_VALUES, v ? JSON.stringify({ id: toBase64(v.credentialId), salt: toBase64(v.prfSalt), pub: toBase64(v.pub), auth: toBase64(v.auth) }) : null);
}

export { passkeysAvailable };

/** Turning the passkey on (M39e): the system saves a passkey for pernce.com
 * and unlocks it once; this device keeps only its public values, so every
 * later backup opens with it too. Throws a PasskeyFailure (passkeysShared):
 * "cancelled" when the sheet was closed, "no_prf" when the provider can't
 * protect backups (M39f). */
export async function turnOnPasskey(): Promise<void> {
  const { credentialId, prfSalt, prf } = await addPasskey();
  keepPasskey(passkeyValuesOf(credentialId, prfSalt, prf));
  notifyChange();
}

/** Turning it off: later backups open with the recovery key only. The
 * passkey stays in the password manager until the person deletes it. */
export function turnOffPasskey() {
  keepPasskey(null);
  notifyChange();
}

/** True if this backup file can be opened with a passkey here: it has one,
 * and this device can use passkeys (M40, M25e). */
export async function canOpenWithPasskey(file: Uint8Array): Promise<boolean> {
  try {
    return backupPasskeyOf(file) !== null && (await passkeysAvailable());
  } catch {
    return false;
  }
}

/** Unlocks the backup's passkey (Face ID, fingerprint or screen lock) and
 * returns how to open it. Throws a PasskeyFailure. */
export async function passkeyOpener(file: Uint8Array): Promise<BackupOpener & { prf: Uint8Array; credentialId: Uint8Array; prfSalt: Uint8Array }> {
  const p = backupPasskeyOf(file);
  if (!p) throw new Error("This backup can't be opened with a passkey. Enter your recovery key.");
  const prf = await unlockPasskey(p.credentialId, p.prfSalt);
  return { prf, ...p };
}

/** After a restore on a fresh install (M40): this device's backups carry on
 * with the same keys. A passkey restore keeps the recovery key's values the
 * backup carries and the passkey's own. */
export function keepRestoredKeys(opener: string | (BackupOpener & { prf: Uint8Array; credentialId: Uint8Array; prfSalt: Uint8Array }), recovery: RecoveryValues | null) {
  if (typeof opener === "string") return keepRecoveryKey(opener);
  if (recovery) setMeta(db, OWN_VALUES, JSON.stringify({ pub: toBase64(recovery.recoveryPub), auth: toBase64(recovery.recoveryAuth) }));
  keepPasskey(passkeyValuesOf(opener.credentialId, opener.prfSalt, opener.prf));
}

/** A new recovery key for this device (no sync account), not yet kept:
 * `text` is shown once (M30) and `keep()` stores only its public values,
 * called on Continue once the key is saved. Leaving before that keeps
 * nothing, so no backup is sealed to a key nobody saved. */
export type NewBackupKey = { text: string; keep: () => void };

export function newBackupRecoveryKey(): NewBackupKey {
  const key = ExpoCrypto.getRandomBytes(32);
  const v = recoveryValuesOf(key);
  return {
    text: formatRecoveryKey(key),
    keep: () => setMeta(db, OWN_VALUES, JSON.stringify({ pub: toBase64(v.recoveryPub), auth: toBase64(v.recoveryAuth) })),
  };
}

/** Keeps the public values of a recovery key the user typed in to restore
 * (M40), so this device's next backups open with the same key. */
export function keepRecoveryKey(text: string) {
  const key = parseRecoveryKey(text);
  if (!key) return;
  const v = recoveryValuesOf(key);
  setMeta(db, OWN_VALUES, JSON.stringify({ pub: toBase64(v.recoveryPub), auth: toBase64(v.recoveryAuth) }));
}

/** True if a backup can be made now, without making a key first. */
export async function canBackUp(): Promise<boolean> {
  return (await backupSource()) !== null;
}

export async function shareEncryptedBackup(): Promise<void> {
  const s = await backupSource();
  if (!s) throw new Error("Make a recovery key first.");
  // Mark the data before the file is built, like the JSON export does.
  const version = dataVersion(db);
  const file = makeEncryptedBackup(db, s.values, { syncMeta: s.syncMeta, passkey: s.passkey });
  await shareBinaryFile(stampedName("pernce-backup", "pernce"), file, "application/octet-stream", "public.data");
  // Counts as a backup: records the time and clears the backup reminder.
  recordEncryptedBackup(db, version);
  notifyChange();
}

export const lastEncryptedBackup = () => lastEncryptedBackupRow(db);

export const pickEncryptedBackup = () => pickBinaryFile(["application/octet-stream", "*/*"]);

export function restoreBackup(file: Uint8Array, opener: string | BackupOpener) {
  const report = restoreEncryptedBackup(db, file, opener);
  notifyChange();
  return report;
}
