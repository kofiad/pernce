import {
  BACKUP_CHUNK_BYTES,
  isColorValue,
  BACKUP_FILE_VERSION,
  backupChunkAad,
  backupChunkNonce,
  backupEncapsAad,
  backupPreamble,
  backupRootAad,
  concatBytes,
  encodeBackupContent,
  encodeBackupHeader,
  parseBackupContent,
  sha256,
  splitBackupFile,
  unwrapRecovery,
  utf8Decode,
  utf8Encode,
  wrapRecovery,
} from "@pernce/core";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { deflateSync, inflateSync } from "fflate";
import { openFrom, openWithKey, randomBytes, recoveryKeys, sealTo, sealWithKey } from "../sync/keys";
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

/** Builds the file. `syncMeta`: where this device's sync stands, so a
 * restore knows which changes to pull after it (null without sync). */
export function makeEncryptedBackup(db: DB, values: RecoveryValues, opts: { syncMeta?: string | null; now?: number } = {}): Uint8Array {
  const raw = utf8Encode(JSON.stringify(exportBackup(db)));
  // Raw DEFLATE (deterministic, no header). Keep it only when it helps, so
  // tiny or incompressible content isn't made larger.
  const deflated = deflateSync(raw);
  const compressed = deflated.length < raw.length;
  const content = encodeBackupContent({
    compression: compressed ? "deflate-raw" : "none",
    json: compressed ? deflated : raw,
    syncMeta: opts.syncMeta == null ? null : utf8Encode(opts.syncMeta),
  });
  return encryptBackupContent(content, values, opts.now ?? Date.now());
}

export function encryptBackupContent(content: Uint8Array, values: RecoveryValues, now: number): Uint8Array {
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
    methods: [{ kind: "recovery", wrapped: wrapRecovery(values.recoveryAuth, sealTo(values.recoveryPub, encaps, backupEncapsAad(fileId))) }],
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
 * position if any, and when the file was made. */
export type OpenedBackup = { json: string; syncMeta: string | null; createdAt: number };

/** Opens a backup with the recovery key (its text form). Throws a message
 * fit to show: not a backup, damaged, or the wrong key. */
export function openEncryptedBackup(file: Uint8Array, recoveryKeyText: string): OpenedBackup {
  const key = parseRecoveryKey(recoveryKeyText);
  if (!key) throw new Error("That doesn't look like a recovery key. Check it and try again.");
  const { header, headerHash, chunks } = splitBackupFile(file);
  const method = header.methods.find((m) => m.kind === "recovery");
  if (!method) throw new Error("This backup can't be opened with a recovery key.");
  const { box, auth } = recoveryKeys(key);
  const sealed = unwrapRecovery(auth, method.wrapped);
  const encaps = sealed && openFrom(box, sealed, backupEncapsAad(header.fileId));
  if (!encaps) throw new Error("That recovery key doesn't open this backup.");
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
  recoveryKeyText: string,
): ImportReport & { createdAt: number; syncMeta: string | null; profile: BackupProfile | null } {
  const opened = openEncryptedBackup(file, recoveryKeyText);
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
  return { ...report, createdAt: opened.createdAt, syncMeta: opened.syncMeta, profile };
}

/** The recovery values for a recovery key (a device without sync that just
 * made one). */
export function recoveryValuesOf(recoveryKey: Uint8Array): RecoveryValues {
  const { box, auth } = recoveryKeys(recoveryKey);
  return { recoveryPub: box.pub, recoveryAuth: auth };
}

export const backupFileName = (now = new Date()) => `pernce-backup-${now.toISOString().slice(0, 10)}.pernce`;

