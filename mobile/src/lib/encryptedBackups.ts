import * as ExpoCrypto from "expo-crypto";
import { fromBase64, toBase64 } from "@pernce/core";
import { notifyChange } from "../data/changes";
import { makeEncryptedBackup, recoveryValuesOf, restoreEncryptedBackup, type RecoveryValues } from "../data/encryptedBackup";
import { getMeta, setMeta } from "../data/meta";
import { db } from "../db/client";
import { setRandomSource } from "../sync/keys";
import { formatRecoveryKey } from "../sync/recoveryKey";
import { pickBinaryFile, shareBinaryFile, stampedName } from "./files";
import { syncApp, syncEnabled } from "./syncFeature";

/** Encrypted backup files (issue #34, docs/design M25d/M25e), in every
 * build. The file is sealed to the recovery key's public values: a linked
 * sync account's (so one key opens both), or else this device's own, made
 * the first time and shown once. */

// Random bytes from the platform; the store build never loads the sync wiring.
setRandomSource((n) => ExpoCrypto.getRandomBytes(n));

const OWN_VALUES = "backup_recovery_values";
const LAST_BACKUP = "encrypted_backup_last";

type Source = { values: RecoveryValues; syncMeta: string | null };

async function source(): Promise<Source | null> {
  if (syncEnabled) {
    const fromSync = await syncApp().syncBackupSource();
    if (fromSync) return fromSync;
  }
  const own = getMeta(db, OWN_VALUES);
  if (!own) return null;
  const v = JSON.parse(own) as { pub: string; auth: string };
  return { values: { recoveryPub: fromBase64(v.pub), recoveryAuth: fromBase64(v.auth) }, syncMeta: null };
}

/** Makes this device's own recovery key (no sync account) and keeps only
 * its public values. Returns the key to show once. */
export function newBackupRecoveryKey(): string {
  const key = ExpoCrypto.getRandomBytes(32);
  const v = recoveryValuesOf(key);
  setMeta(db, OWN_VALUES, JSON.stringify({ pub: toBase64(v.recoveryPub), auth: toBase64(v.recoveryAuth) }));
  return formatRecoveryKey(key);
}

/** True if a backup can be made now, without making a key first. */
export async function canBackUp(): Promise<boolean> {
  return (await source()) !== null;
}

export async function shareEncryptedBackup(): Promise<void> {
  const s = await source();
  if (!s) throw new Error("Make a recovery key first.");
  const file = makeEncryptedBackup(db, s.values, { syncMeta: s.syncMeta });
  await shareBinaryFile(stampedName("pernce-backup", "pernce"), file, "application/octet-stream", "public.data");
  setMeta(db, LAST_BACKUP, new Date().toISOString());
  notifyChange();
}

export const lastEncryptedBackup = () => getMeta(db, LAST_BACKUP);

export const pickEncryptedBackup = () => pickBinaryFile(["application/octet-stream", "*/*"]);

export function restoreBackup(file: Uint8Array, recoveryKey: string) {
  const report = restoreEncryptedBackup(db, file, recoveryKey);
  notifyChange();
  return report;
}
