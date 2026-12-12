// SPDX-License-Identifier: AGPL-3.0-only
import { bytesEqual, concatBytes, utf8Encode } from "./bytes";
import { enc, EncReader } from "./enc";
import { hkdfSha256, sha256 } from "./sha256";

/** The encrypted backup file (docs/whatsapp-research.md 7.4, issue #34).
 *
 *   file    = MAGIC (8) || u32 header length || header || chunk_0 || … || chunk_n-1
 *   header  = enc("pernce-backup-v1", version, fileId, createdAt, chunkSize,
 *                 chunks, size, noncePrefix, rootWrapped, m, for each method:
 *                 kind, wrapped)
 *   root key   random 32 bytes; encrypts the content
 *   encaps key random 32 bytes; rootWrapped = seal(encaps, root, rootAad)
 *   method "recovery": wrapped = c || HMAC(recoveryAuth, c),
 *                      c = sealTo(recoveryPub, encaps, encapsAad)
 *              (the same values as sync recovery: one key opens both)
 *   method "passkey" (#37): wrapped = enc("pernce-backup-passkey-v1",
 *                      credentialId, prfSalt, c || HMAC(auth, c)),
 *                      c = sealTo(passkeyPub, encaps, encapsAad), where
 *                      passkeyPub and auth derive from the passkey's
 *                      WebAuthn PRF output for prfSalt (backupPasskeyDerivations)
 *   chunk_i  = XChaCha20-Poly1305(root, noncePrefix || u64be(i), plaintext_i,
 *                                 chunkAad(fileId, i, final, SHA-256(header)))
 *              a STREAM construction: every chunk but the last is chunkSize
 *              bytes of plaintext; the last carries final = true, so a file
 *              cut short or with chunks moved doesn't open.
 *   content  = enc("pernce-backup-content-v1", compression, json, syncMeta,
 *                  recovery) where json is the app's export
 *              (mobile/src/data/backup.ts), syncMeta the sync position or
 *              empty, and recovery the recovery key's public values (so a
 *              device restored with a passkey seals to the same key).
 *
 * Sealing happens on the device; core gives the exact bytes. Methods are
 * entries in the header, so adding one never re-encrypts the content. */

export const BACKUP_MAGIC = utf8Encode("PERNCEBK");
export const BACKUP_FILE_VERSION = 1;
export const BACKUP_CHUNK_BYTES = 64 * 1024;
const TAG = 16;
const NONCE_PREFIX = 16;

export type BackupMethodKind = "recovery" | "passkey";
export type BackupMethod = { kind: BackupMethodKind; wrapped: Uint8Array };

export type BackupHeader = {
  version: number;
  fileId: Uint8Array;
  /** ms */
  createdAt: number;
  chunkSize: number;
  chunks: number;
  /** bytes of plaintext content */
  size: number;
  noncePrefix: Uint8Array;
  rootWrapped: Uint8Array;
  methods: BackupMethod[];
};

export function encodeBackupHeader(h: BackupHeader): Uint8Array {
  if (h.fileId.length !== 16 || h.noncePrefix.length !== NONCE_PREFIX) throw new Error("Bad backup header sizes");
  if (h.methods.length === 0) throw new Error("A backup needs at least one way to open it");
  return enc(
    "pernce-backup-v1",
    h.version,
    h.fileId,
    h.createdAt,
    h.chunkSize,
    h.chunks,
    h.size,
    h.noncePrefix,
    h.rootWrapped,
    h.methods.length,
    ...h.methods.flatMap((m) => [m.kind, m.wrapped]),
  );
}

export function parseBackupHeader(bytes: Uint8Array): BackupHeader {
  const r = new EncReader(bytes, "pernce-backup-v1");
  const version = r.u64();
  if (version !== BACKUP_FILE_VERSION) throw new Error(`This backup was made by a newer version of Pernce (format ${version}).`);
  const fileId = r.fixed(16);
  const createdAt = r.u64();
  const chunkSize = r.u64();
  const chunks = r.u64();
  const size = r.u64();
  const noncePrefix = r.fixed(NONCE_PREFIX);
  const rootWrapped = r.bytesField();
  const n = r.count(8);
  const methods: BackupMethod[] = [];
  for (let i = 0; i < n; i++) {
    const kind = r.string() as BackupMethodKind;
    methods.push({ kind, wrapped: r.bytesField() });
  }
  r.end();
  if (chunkSize < 1 || chunkSize > 16 * 1024 * 1024 || chunks !== Math.max(1, Math.ceil(size / chunkSize))) throw new Error("This backup's header is damaged.");
  return { version, fileId, createdAt, chunkSize, chunks, size, noncePrefix, rootWrapped, methods };
}

export const backupRootAad = (fileId: Uint8Array) => enc("pernce-backup-root-v1", fileId);
export const backupEncapsAad = (fileId: Uint8Array) => enc("pernce-backup-encaps-v1", fileId);
export const backupChunkAad = (fileId: Uint8Array, index: number, final: boolean, headerHash: Uint8Array) => enc("pernce-backup-chunk-v1", fileId, index, final, headerHash);

/** The 24-byte nonce of chunk `i`: the file's 16-byte prefix and i. */
export function backupChunkNonce(prefix: Uint8Array, index: number): Uint8Array {
  const out = new Uint8Array(24);
  out.set(prefix);
  const view = new DataView(out.buffer);
  view.setUint32(16, Math.floor(index / 2 ** 32));
  view.setUint32(20, index >>> 0);
  return out;
}

/** MAGIC || u32 header length || header. */
export function backupPreamble(headerBytes: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, headerBytes.length);
  return concatBytes(BACKUP_MAGIC, len, headerBytes);
}

/** Splits a file into its header and the chunks' ciphertexts. Throws on a
 * file that isn't a Pernce backup or is cut short. */
export function splitBackupFile(file: Uint8Array): { header: BackupHeader; headerHash: Uint8Array; chunks: Uint8Array[] } {
  if (file.length < 12 || !bytesEqual(file.subarray(0, 8), BACKUP_MAGIC)) throw new Error("This isn't an encrypted Pernce backup.");
  const headerLen = new DataView(file.buffer, file.byteOffset + 8, 4).getUint32(0);
  if (12 + headerLen > file.length) throw new Error("This backup is cut short.");
  const headerBytes = file.subarray(12, 12 + headerLen);
  const header = parseBackupHeader(headerBytes);
  const chunks: Uint8Array[] = [];
  let o = 12 + headerLen;
  for (let i = 0; i < header.chunks; i++) {
    const plain = i < header.chunks - 1 ? header.chunkSize : header.size - header.chunkSize * (header.chunks - 1);
    const len = plain + TAG;
    if (o + len > file.length) throw new Error("This backup is cut short.");
    chunks.push(file.subarray(o, o + len));
    o += len;
  }
  if (o !== file.length) throw new Error("This backup has extra bytes at the end.");
  return { header, headerHash: sha256(headerBytes), chunks };
}

/** How the content's `json` bytes are compressed before encryption.
 * "none" or raw DEFLATE (no zlib/gzip header). The device compresses and
 * decompresses (mobile/src/data/encryptedBackup.ts); core only records
 * which was used, so core keeps no dependency on a compressor. The file
 * version stays 1: no released app has written a backup yet. */
export type BackupCompression = "none" | "deflate-raw";

const COMPRESSIONS: readonly BackupCompression[] = ["none", "deflate-raw"];

/** The recovery key's public values the file was sealed to. A device that
 * restores with a passkey (#37) never sees the recovery key, so it takes
 * these from the content and its own backups open with the same key. */
export type BackupRecoveryValues = { pub: Uint8Array; auth: Uint8Array };

/** The content as it sits inside the file: `json` is the app's export
 * (`exportBackup()`), serialized and then compressed as `compression` says;
 * `syncMeta` is the sync position (uncompressed) or null; `recovery` the
 * recovery key's public values, or null. */
export type BackupContent = { compression: BackupCompression; json: Uint8Array; syncMeta: Uint8Array | null; recovery: BackupRecoveryValues | null };

export const encodeBackupContent = (c: BackupContent) =>
  enc("pernce-backup-content-v1", c.compression, c.json, c.syncMeta, c.recovery ? enc("pernce-backup-recovery-v1", c.recovery.pub, c.recovery.auth) : null);

export function parseBackupContent(bytes: Uint8Array): BackupContent {
  const r = new EncReader(bytes, "pernce-backup-content-v1");
  const compression = r.string();
  if (!COMPRESSIONS.includes(compression as BackupCompression)) throw new Error("This backup uses a compression this version of Pernce doesn't know.");
  const json = r.bytesField();
  const meta = r.bytesField();
  // Files written before the recovery field (`.pernce` exports from
  // before #37, same file version) end after syncMeta.
  const rec = r.atEnd() ? new Uint8Array(0) : r.bytesField();
  r.end();
  let recovery: BackupRecoveryValues | null = null;
  if (rec.length) {
    const rr = new EncReader(rec, "pernce-backup-recovery-v1");
    recovery = { pub: rr.fixed(32), auth: rr.fixed(32) };
    rr.end();
  }
  return { compression: compression as BackupCompression, json, syncMeta: meta.length ? meta : null, recovery };
}

/** The "passkey" method (#37, docs/backup-format.md). WhatsApp combines the
 * passkey's PRF output with a server-held key; Pernce uses the PRF output
 * alone (docs/whatsapp-research.md §6). A device that adds a passkey runs
 * PRF once and keeps the X25519 public key and the MAC key (`auth`), as it
 * keeps a recovery key's values, so automatic backups seal to it without
 * asking for Face ID. Opening runs PRF again. */
export type BackupPasskeyEntry = {
  /** The WebAuthn credential id (raw bytes), so a restore can ask for it. */
  credentialId: Uint8Array;
  /** The PRF input (32 random bytes, chosen when the passkey was added). */
  prfSalt: Uint8Array;
  /** sealed || HMAC-SHA256(auth, sealed), as wrapRecovery. */
  wrapped: Uint8Array;
};

export const BACKUP_PASSKEY_SALT_BYTES = 32;

export function encodeBackupPasskeyEntry(e: BackupPasskeyEntry): Uint8Array {
  if (e.credentialId.length < 1 || e.credentialId.length > 1023) throw new Error("Bad passkey credential id");
  if (e.prfSalt.length !== BACKUP_PASSKEY_SALT_BYTES) throw new Error("A passkey PRF salt is 32 bytes");
  return enc("pernce-backup-passkey-v1", e.credentialId, e.prfSalt, e.wrapped);
}

export function parseBackupPasskeyEntry(bytes: Uint8Array): BackupPasskeyEntry {
  const r = new EncReader(bytes, "pernce-backup-passkey-v1");
  const credentialId = r.bytesField();
  const prfSalt = r.fixed(BACKUP_PASSKEY_SALT_BYTES);
  const wrapped = r.bytesField();
  r.end();
  if (credentialId.length < 1 || credentialId.length > 1023) throw new Error("This backup's header is damaged.");
  return { credentialId, prfSalt, wrapped };
}

/** From the passkey's PRF output (32 bytes, WebAuthn `prf.results.first`
 * for the entry's salt): k = HKDF(prf, "pernce-backup-passkey-v1"), then
 * an X25519 secret and a MAC key from k, as a recovery key gives its own
 * (syncKeys.ts recoveryDerivations). */
export function backupPasskeyDerivations(prfOutput: Uint8Array): { boxSecret: Uint8Array; auth: Uint8Array } {
  if (prfOutput.length !== 32) throw new Error("A passkey PRF output is 32 bytes");
  const none = new Uint8Array(0);
  const k = hkdfSha256(prfOutput, none, utf8Encode("pernce-backup-passkey-v1"), 32);
  return {
    boxSecret: hkdfSha256(k, none, utf8Encode("pernce-backup-passkey-box-v1"), 32),
    auth: hkdfSha256(k, none, utf8Encode("pernce-backup-passkey-auth-v1"), 32),
  };
}
