// SPDX-License-Identifier: AGPL-3.0-only
import {
  BACKUP_CHUNK_BYTES,
  isColorValue,
  BACKUP_FILE_VERSION,
  backupChunkAad,
  backupChunkNonce,
  backupEncapsAad,
  backupPreamble,
  backupPasskeyDerivations,
  backupRootAad,
  concatBytes,
  encodeBackupPasskeyEntry,
  encodeBackupContent,
  encodeBackupHeader,
  parseBackupContent,
  parseBackupPasskeyEntry,
  sha256,
  splitBackupFile,
  unwrapRecovery,
  utf8Decode,
  utf8Encode,
  wrapRecovery,
} from "@pernce/core";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { deflateSync, inflateSync } from "fflate";
import { boxKeyFromSecret, openFrom, openWithKey, randomBytes, recoveryKeys, sealTo, sealWithKey, type BoxKey } from "../sync/keys";
import { parseRecoveryKey } from "../sync/recoveryKey";
import { exportBackup, importBackup, type ImportReport } from "./backup";
import type { DB } from "./db";
import { isIcon } from "./look";

/** Encrypted backups (issue #34, core backupFormat.ts): the app's export,
 * encrypted so that only the recovery key opens it. Made from the recovery
 * key's public values (`recoveryPub`, `recoveryAuth`), so no device needs
 * the key itself: sync accounts already hold them in their bundle, and a
 * device without sync keeps its own (lib/encryptedBackups.ts). */

export type RecoveryValues = { recoveryPub: Uint8Array; recoveryAuth: Uint8Array };

/** A passkey's public values (#37): what a device keeps after adding a
 * passkey or restoring with one, so its backups open with that passkey
 * too, with no Face ID prompt to make them. `pub` and `auth` derive from
 * the passkey's PRF output for `prfSalt` (core backupPasskeyDerivations). */
export type PasskeyValues = { credentialId: Uint8Array; prfSalt: Uint8Array; pub: Uint8Array; auth: Uint8Array };

export function passkeyValuesOf(credentialId: Uint8Array, prfSalt: Uint8Array, prfOutput: Uint8Array): PasskeyValues {
  const { box, auth } = passkeyKeys(prfOutput);
  return { credentialId, prfSalt, pub: box.pub, auth };
}

function passkeyKeys(prfOutput: Uint8Array): { box: BoxKey; auth: Uint8Array } {
  const d = backupPasskeyDerivations(prfOutput);
  return { box: boxKeyFromSecret(d.boxSecret), auth: d.auth };
}

/** Builds the file. `syncMeta`: where this device's sync stands, so a
 * restore knows which changes to pull after it (null without sync). */
export function makeEncryptedBackup(
  db: DB,
  values: RecoveryValues,
  opts: { syncMeta?: string | null; now?: number; passkey?: PasskeyValues | null } = {},
): Uint8Array {
  const raw = utf8Encode(JSON.stringify(exportBackup(db)));
  // Raw DEFLATE (deterministic, no header). Keep it only when it helps, so
  // tiny or incompressible content isn't made larger.
  const deflated = deflateSync(raw);
  const compressed = deflated.length < raw.length;
  const content = encodeBackupContent({
    compression: compressed ? "deflate-raw" : "none",
    json: compressed ? deflated : raw,
    syncMeta: opts.syncMeta == null ? null : utf8Encode(opts.syncMeta),
    recovery: { pub: values.recoveryPub, auth: values.recoveryAuth },
  });
  return encryptBackupContent(content, values, opts.now ?? Date.now(), opts.passkey ?? null);
}

export function encryptBackupContent(content: Uint8Array, values: RecoveryValues, now: number, passkey: PasskeyValues | null = null): Uint8Array {
  const fileId = randomBytes(16);
  const root = randomBytes(32);
  const encaps = randomBytes(32);
  const noncePrefix = randomBytes(16);
  const chunks = Math.max(1, Math.ceil(content.length / BACKUP_CHUNK_BYTES));
  const headerBytes = encodeBackupHeader({
    version: BACKUP_FILE_VERSION,
    fileId,
    createdAt: now,
    chunkSize: BACKUP_CHUNK_BYTES,
    chunks,
    size: content.length,
    noncePrefix,
    rootWrapped: sealWithKey(encaps, root, backupRootAad(fileId)),
    methods: [
      { kind: "recovery", wrapped: wrapRecovery(values.recoveryAuth, sealTo(values.recoveryPub, encaps, backupEncapsAad(fileId))) },
      ...(passkey
        ? [
            {
              kind: "passkey" as const,
              wrapped: encodeBackupPasskeyEntry({
                credentialId: passkey.credentialId,
                prfSalt: passkey.prfSalt,
                wrapped: wrapRecovery(passkey.auth, sealTo(passkey.pub, encaps, backupEncapsAad(fileId))),
              }),
            },
          ]
        : []),
    ],
  });
  const headerHash = sha256(headerBytes);
  const parts = [backupPreamble(headerBytes)];
  for (let i = 0; i < chunks; i++) {
    const plain = content.subarray(i * BACKUP_CHUNK_BYTES, (i + 1) * BACKUP_CHUNK_BYTES);
    const aad = backupChunkAad(fileId, i, i === chunks - 1, headerHash);
    parts.push(xchacha20poly1305(root, backupChunkNonce(noncePrefix, i), aad).encrypt(plain));
  }
  return concatBytes(...parts);
}

/** The decoded content of a backup: the export JSON as text, the sync
 * position if any, when the file was made, and the recovery key's public
 * values it was sealed to (null in a file made without them). */
export type OpenedBackup = { json: string; syncMeta: string | null; createdAt: number; recovery: RecoveryValues | null };

/** How to open a backup: the recovery key as typed, or the PRF output of
 * the backup's passkey (#37) for the salt in its header (backupPasskeyOf). */
export type BackupOpener = { recoveryKey: string } | { prf: Uint8Array };

/** The passkey a backup can be opened with (its credential id and PRF
 * salt), or null when it has none. Throws on a file that isn't a backup. */
export function backupPasskeyOf(file: Uint8Array): { credentialId: Uint8Array; prfSalt: Uint8Array } | null {
  const { header } = splitBackupFile(file);
  const method = header.methods.find((m) => m.kind === "passkey");
  if (!method) return null;
  const { credentialId, prfSalt } = parseBackupPasskeyEntry(method.wrapped);
  return { credentialId, prfSalt };
}

/** A message fit to show when a passkey doesn't open a backup (M40b). */
export const PASSKEY_MISMATCH = "That passkey doesn't open this backup. Choose the passkey you saved when you turned it on, or enter your recovery key.";

/** Opens a backup with the recovery key (its text form) or a passkey's PRF
 * output. Throws a message fit to show: not a backup, damaged, or the
 * wrong key. */
export function openEncryptedBackup(file: Uint8Array, opener: string | BackupOpener): OpenedBackup {
  const by: BackupOpener = typeof opener === "string" ? { recoveryKey: opener } : opener;
  const { header, headerHash, chunks } = splitBackupFile(file);
  const aad = backupEncapsAad(header.fileId);
  let encaps: Uint8Array | null;
  if ("prf" in by) {
    const method = header.methods.find((m) => m.kind === "passkey");
    if (!method) throw new Error("This backup can't be opened with a passkey. Enter your recovery key.");
    const { box, auth } = passkeyKeys(by.prf);
    const sealed = unwrapRecovery(auth, parseBackupPasskeyEntry(method.wrapped).wrapped);
    encaps = sealed && openFrom(box, sealed, aad);
    if (!encaps) throw new Error(PASSKEY_MISMATCH);
  } else {
    const key = parseRecoveryKey(by.recoveryKey);
    if (!key) throw new Error("That doesn't look like a recovery key. Check it and try again.");
    const method = header.methods.find((m) => m.kind === "recovery");
    if (!method) throw new Error("This backup can't be opened with a recovery key.");
    const { box, auth } = recoveryKeys(key);
    const sealed = unwrapRecovery(auth, method.wrapped);
    encaps = sealed && openFrom(box, sealed, aad);
    if (!encaps) throw new Error("That recovery key doesn't open this backup.");
  }
  const root = openWithKey(encaps, header.rootWrapped, backupRootAad(header.fileId));
  if (!root) throw new Error("This backup is damaged.");
  const plain: Uint8Array[] = [];
  chunks.forEach((c, i) => {
    try {
      plain.push(xchacha20poly1305(root, backupChunkNonce(header.noncePrefix, i), backupChunkAad(header.fileId, i, i === chunks.length - 1, headerHash)).decrypt(c));
    } catch {
      throw new Error("This backup is damaged or incomplete.");
    }
  });
  const content = parseBackupContent(concatBytes(...plain));
  let jsonBytes: Uint8Array;
  try {
    jsonBytes = content.compression === "deflate-raw" ? inflateSync(content.json) : content.json;
  } catch {
    throw new Error("This backup is damaged or incomplete.");
  }
  return {
    json: utf8Decode(jsonBytes),
    syncMeta: content.syncMeta === null ? null : utf8Decode(content.syncMeta),
    createdAt: header.createdAt,
    recovery: content.recovery && { recoveryPub: content.recovery.pub, recoveryAuth: content.recovery.auth },
  };
}

/** The profile a backup holds, to set up a fresh install with (the import
 * only updates a profile that exists). */
export type BackupProfile = { name: string; baseCurrency: string; color?: string; icon?: string | null };

/** Restores a backup into this device's data (the JSON import's rules:
 * rows are added or updated, nothing here is deleted). */
export function restoreEncryptedBackup(
  db: DB,
  file: Uint8Array,
  opener: string | BackupOpener,
): ImportReport & { createdAt: number; syncMeta: string | null; profile: BackupProfile | null; recovery: RecoveryValues | null } {
  const opened = openEncryptedBackup(file, opener);
  const json: unknown = JSON.parse(opened.json);
  const report = importBackup(db, json);
  const p = (json as { profile?: { name?: unknown; baseCurrency?: unknown; color?: unknown; icon?: unknown } | null }).profile;
  const profile: BackupProfile | null =
    p && typeof p.baseCurrency === "string"
      ? {
          name: typeof p.name === "string" ? p.name : "",
          baseCurrency: p.baseCurrency,
          ...(isColorValue(p.color) ? { color: p.color } : {}),
          ...(p.icon === null || isIcon(p.icon) ? { icon: p.icon } : {}),
        }
      : null;
  return { ...report, createdAt: opened.createdAt, syncMeta: opened.syncMeta, profile, recovery: opened.recovery };
}

/** The recovery values for a recovery key (a device without sync that just
 * made one). */
export function recoveryValuesOf(recoveryKey: Uint8Array): RecoveryValues {
  const { box, auth } = recoveryKeys(recoveryKey);
  return { recoveryPub: box.pub, recoveryAuth: auth };
}

export const backupFileName = (now = new Date()) => `pernce-backup-${now.toISOString().slice(0, 10)}.pernce`;

