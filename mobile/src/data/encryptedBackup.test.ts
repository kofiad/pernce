import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import { BACKUP_CHUNK_BYTES, encodeBackupContent, splitBackupFile } from "@pernce/core";
import { setRandomSource } from "../sync/keys";
import { formatRecoveryKey } from "../sync/recoveryKey";
import { createAccount, listAccounts } from "./accounts";
import { encryptBackupContent, makeEncryptedBackup, openEncryptedBackup, recoveryValuesOf, restoreEncryptedBackup } from "./encryptedBackup";
import { setupProfile } from "./profile";
import { createTestDb } from "./test-utils";
import { createTransaction, listTransactions } from "./transactions";

setRandomSource((n) => webcrypto.getRandomValues(new Uint8Array(n)));

const keyBytes = () => webcrypto.getRandomValues(new Uint8Array(32));

test("an encrypted backup restores into a fresh device with the recovery key", async () => {
  const a = await createTestDb();
  setupProfile(a, { name: "Ama", baseCurrency: "GHS" });
  const acc = createAccount(a, { name: "Wave", type: "mobile_money", currency: "XOF", color: "primary", openingBalance: 5000_00 });
  createTransaction(a, { type: "income", accountId: acc, amount: 1250_00, note: "Salary", occurredAt: "2026-10-01" });
  const key = keyBytes();
  const file = makeEncryptedBackup(a, recoveryValuesOf(key), { syncMeta: '{"cursor":42}' });
  assert.ok(!new TextDecoder("latin1").decode(file).includes("Salary"), "nothing readable in the file");

  const b = await createTestDb();
  const report = restoreEncryptedBackup(b, file, formatRecoveryKey(key));
  assert.equal(report.syncMeta, '{"cursor":42}');
  assert.deepEqual(listAccounts(b).map((x) => x.name), ["Wave"]);
  assert.equal(listTransactions(b)[0].note, "Salary");
});

test("the wrong key, a damaged or cut file, swapped chunks and other files are all refused", async () => {
  const key = keyBytes();
  const values = recoveryValuesOf(key);
  // Three chunks of content.
  const content = encodeBackupContent({ json: "x".repeat(BACKUP_CHUNK_BYTES * 2 + 100), syncMeta: null });
  const file = encryptBackupContent(content, values, Date.now());
  assert.equal(splitBackupFile(file).chunks.length, 3);
  assert.equal(openEncryptedBackup(file, formatRecoveryKey(key)).json.length, BACKUP_CHUNK_BYTES * 2 + 100);

  assert.throws(() => openEncryptedBackup(file, formatRecoveryKey(keyBytes())), /doesn’t open|doesn't open/);
  assert.throws(() => openEncryptedBackup(file, "not a key"), /recovery key/);
  assert.throws(() => openEncryptedBackup(file.subarray(0, file.length - 10), formatRecoveryKey(key)), /cut short/);
  assert.throws(() => openEncryptedBackup(new Uint8Array([...file, 1]), formatRecoveryKey(key)), /extra bytes/);
  assert.throws(() => openEncryptedBackup(new TextEncoder().encode('{"format":"pernce-mobile-backup"}'), formatRecoveryKey(key)), /isn't an encrypted Pernce backup/);

  const { chunks } = splitBackupFile(file);
  const start = file.length - chunks[1].length - chunks[2].length;
  const swapped = Uint8Array.from(file);
  // Chunks 0 and 1 have the same size: swap them.
  const c0 = file.subarray(start - chunks[0].length, start);
  const c1 = file.subarray(start, start + chunks[1].length);
  swapped.set(c1, start - chunks[0].length);
  swapped.set(c0, start);
  assert.throws(() => openEncryptedBackup(swapped, formatRecoveryKey(key)), /damaged/);

  // A changed header (here the creation time) breaks every chunk's binding.
  const tampered = Uint8Array.from(file);
  const createdAtOffset = 12 + 4 + "pernce-backup-v1".length + 4 + 8 + 4 + 16 + 4 + 7;
  tampered[createdAtOffset] ^= 1;
  assert.throws(() => openEncryptedBackup(tampered, formatRecoveryKey(key)), /damaged/);

});
