import * as ExpoCrypto from "expo-crypto";
import { fromBase64, toBase64 } from "@pernce/core";
import { dataVersion, lastEncryptedBackup as lastEncryptedBackupRow, recordEncryptedBackup } from "../data/backupReminder";
import { notifyChange } from "../data/changes";
import { makeEncryptedBackup, recoveryValuesOf, restoreEncryptedBackup, type RecoveryValues } from "../data/encryptedBackup";
import { getMeta, setMeta } from "../data/meta";
import { db } from "../db/client";
import { setRandomSource } from "../sync/keys";
import { formatRecoveryKey, parseRecoveryKey } from "../sync/recoveryKey";
import { pickBinaryFile, shareBinaryFile, stampedName } from "./files";
import { syncApp, syncEnabled } from "./syncFeature";

/** Encrypted backup files (issue #34, docs/design M25d/M25e), in every
 * build. The file is sealed to the recovery key's public values: a linked
 * sync account's (so one key opens both), or else this device's own, made
 * the first time and shown once. */

// Random bytes from the platform; the store build never loads the sync wiring.
setRandomSource((n) => ExpoCrypto.getRandomBytes(n));

const OWN_VALUES = "backup_recovery_values";

type Source = { values: RecoveryValues; syncMeta: string | null };

/** What a backup is sealed to, or null until a recovery key is made. */
export async function backupSource(): Promise<Source | null> {
  if (syncEnabled) {
    const fromSync = await syncApp().syncBackupSource();
    if (fromSync) return fromSync;
  }
  const own = getMeta(db, OWN_VALUES);
  if (!own) return null;
  const v = JSON.parse(own) as { pub: string; auth: string };
  return { values: { recoveryPub: fromBase64(v.pub), recoveryAuth: fromBase64(v.auth) }, syncMeta: null };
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
  const file = makeEncryptedBackup(db, s.values, { syncMeta: s.syncMeta });
  await shareBinaryFile(stampedName("pernce-backup", "pernce"), file, "application/octet-stream", "public.data");
  // Counts as a backup: records the time and clears the backup reminder.
  recordEncryptedBackup(db, version);
  notifyChange();
}

export const lastEncryptedBackup = () => lastEncryptedBackupRow(db);

export const pickEncryptedBackup = () => pickBinaryFile(["application/octet-stream", "*/*"]);

export function restoreBackup(file: Uint8Array, recoveryKey: string) {
  const report = restoreEncryptedBackup(db, file, recoveryKey);
  notifyChange();
  return report;
}
