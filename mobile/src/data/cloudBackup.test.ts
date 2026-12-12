// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { setRandomSource } from "../sync/keys";
import { formatRecoveryKey } from "../sync/recoveryKey";
import { createAccount, listAccounts } from "./accounts";
import { backupDue, dataVersion, lastEncryptedBackup } from "./backupReminder";
import { listCategories } from "./categories";
import {
  BACKUP_EVERY_MS,
  CURRENT_BACKUP,
  PREVIOUS_BACKUP,
  RETRY_AFTER_MS,
  classifyCloudError,
  cloudBackupDue,
  cloudBackupStatus,
  cloudBackupsSetUp,
  findCloudBackup,
  recordCloudAccount,
  recordCloudAttempt,
  recordCloudError,
  recordCloudUploaded,
  recordCloudWritten,
  setCloudBackupsOn,
  writeGenerations,
  type CloudStore,
} from "./cloudBackup";
import { makeEncryptedBackup, recoveryValuesOf, restoreEncryptedBackup } from "./encryptedBackup";
import { getProfile, setupProfile, setupRestoredProfile, updateProfile } from "./profile";
import { createTestDb } from "./test-utils";
import { createTransaction } from "./transactions";

setRandomSource((n) => webcrypto.getRandomValues(new Uint8Array(n)));

const T0 = new Date("2026-12-01T09:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

/** An in-memory cloud folder; `failWrites` names files whose write throws. */
function memoryStore(failWrites: string[] = []) {
  const files = new Map<string, Uint8Array>();
  const store: CloudStore = {
    exists: async (name) => files.has(name),
    read: async (name) => {
      const f = files.get(name);
      if (!f) throw Object.assign(new Error("not found"), { code: "ERR_FILE_NOT_FOUND" });
      return f;
    },
    write: async (name, bytes) => {
      if (failWrites.includes(name)) throw Object.assign(new Error("The operation couldn’t be completed. (NSFileWriteOutOfSpaceError)"), { code: "ERR_WRITE_ERROR" });
      files.set(name, bytes);
    },
  };
  return { store, files };
}

async function ledger() {
  const db = await createTestDb();
  setupProfile(db, { name: "Ama", baseCurrency: "GHS" });
  const acc = createAccount(db, { name: "Wave", type: "mobile_money", currency: "XOF", color: "primary", openingBalance: 5000_00 });
  return { db, acc };
}

const key = webcrypto.getRandomValues(new Uint8Array(32));

test("an automatic backup is due once when turned on, then after changes at most daily", async () => {
  const { db, acc } = await ledger();
  assert.equal(cloudBackupDue(db, T0), false, "off");
  assert.equal(cloudBackupsSetUp(db), false);
  setCloudBackupsOn(db, true);
  assert.equal(cloudBackupDue(db, T0), true, "never made");

  recordCloudWritten(db, dataVersion(db), T0);
  assert.equal(cloudBackupDue(db, at(BACKUP_EVERY_MS * 3)), false, "nothing changed");
  createTransaction(db, { type: "expense", accountId: acc, amount: 100, occurredAt: "2026-12-01" });
  assert.equal(cloudBackupDue(db, at(BACKUP_EVERY_MS - 1)), false, "changed, but not a day yet");
  assert.equal(cloudBackupDue(db, at(BACKUP_EVERY_MS)), true);
  assert.equal(cloudBackupDue(db, at(-1)), true, "a clock set back counts as long ago");

  setCloudBackupsOn(db, false);
  assert.equal(cloudBackupDue(db, at(BACKUP_EVERY_MS)), false, "off again");
  assert.equal(cloudBackupsSetUp(db), true, "made once: the settings screen, not the first-time one");
});

test("a failed backup is retried an hour after the attempt, whatever changed", async () => {
  const { db } = await ledger();
  setCloudBackupsOn(db, true);
  recordCloudWritten(db, dataVersion(db), T0);
  recordCloudAttempt(db, at(1000));
  recordCloudError(db, "quota", undefined, at(1000));
  assert.equal(cloudBackupDue(db, at(1000 + RETRY_AFTER_MS - 1)), false);
  assert.equal(cloudBackupDue(db, at(1000 + RETRY_AFTER_MS)), true);
});

test("status: written, then uploaded; an error keeps the last good backup's time", async () => {
  const { db } = await ledger();
  assert.deepEqual(cloudBackupStatus(db), { on: false, writtenAt: null, goodAt: null, waiting: false, error: null, account: null });

  recordCloudWritten(db, dataVersion(db), T0);
  assert.equal(cloudBackupStatus(db).waiting, true, "in the folder, not uploaded yet");
  recordCloudUploaded(db);
  assert.equal(cloudBackupStatus(db).goodAt, T0.toISOString());
  assert.equal(cloudBackupStatus(db).waiting, false);

  recordCloudWritten(db, dataVersion(db), at(BACKUP_EVERY_MS));
  recordCloudError(db, "quota", undefined, at(BACKUP_EVERY_MS + 5000));
  const s = cloudBackupStatus(db);
  assert.equal(s.error?.kind, "quota", "the quota error is kept to show, not swallowed");
  assert.equal(s.goodAt, T0.toISOString(), "last good backup stays the uploaded one");
  assert.equal(s.waiting, false);

  recordCloudWritten(db, dataVersion(db), at(2 * BACKUP_EVERY_MS));
  assert.equal(cloudBackupStatus(db).error, null, "a new write clears it");
});

test("a cloud backup counts as an encrypted backup and clears the reminder", async () => {
  const { db, acc } = await ledger();
  for (let i = 0; i < 10; i++) createTransaction(db, { type: "expense", accountId: acc, amount: 100, occurredAt: "2026-12-01" });
  db.run(sql`update transactions set created_at = ${T0.toISOString()}`);
  const later = at(40 * 86_400_000);
  assert.equal(backupDue(db, later), true);
  recordCloudWritten(db, dataVersion(db), later);
  assert.equal(lastEncryptedBackup(db), later.toISOString());
  assert.equal(backupDue(db, later), false);
});

test("two generations: the previous backup is kept, and a failed write never leaves none", async () => {
  const { db } = await ledger();
  const values = recoveryValuesOf(key);
  const first = makeEncryptedBackup(db, values, { now: 1 });
  const second = makeEncryptedBackup(db, values, { now: 2 });
  const third = makeEncryptedBackup(db, values, { now: 3 });

  const { store, files } = memoryStore();
  await writeGenerations(store, first);
  assert.deepEqual([...files.keys()], [CURRENT_BACKUP], "nothing to rotate the first time");
  await writeGenerations(store, second);
  assert.equal(files.get(CURRENT_BACKUP), second);
  assert.equal(files.get(PREVIOUS_BACKUP), first);

  // The new file can't be written: the copy made before it is complete.
  const failing = memoryStore([CURRENT_BACKUP]);
  failing.files.set(CURRENT_BACKUP, second);
  failing.files.set(PREVIOUS_BACKUP, first);
  await assert.rejects(writeGenerations(failing.store, third));
  assert.equal(failing.files.get(CURRENT_BACKUP), second, "the current one is untouched");
  assert.equal(failing.files.get(PREVIOUS_BACKUP), second);
  assert.equal((await findCloudBackup(failing.store))?.createdAt, 2);

  // A damaged current file isn't copied over a good previous one.
  const damaged = memoryStore();
  damaged.files.set(CURRENT_BACKUP, new Uint8Array([1, 2, 3]));
  damaged.files.set(PREVIOUS_BACKUP, first);
  assert.equal((await findCloudBackup(damaged.store))?.name, PREVIOUS_BACKUP, "restore falls back to the previous file");
  await writeGenerations(damaged.store, third);
  assert.equal(damaged.files.get(PREVIOUS_BACKUP), first);
  assert.equal(damaged.files.get(CURRENT_BACKUP), third);
});

test("restore on a fresh install: the backup found in the cloud brings the data and the profile", async () => {
  const { db: a, acc } = await ledger();
  updateProfile(a, { color: "#3366aa", icon: "user" });
  const salary = listCategories(a).find((x) => x.kind === "income")!.id;
  createTransaction(a, { type: "income", accountId: acc, amount: 1250_00, note: "Salary", occurredAt: "2026-10-01", categoryId: salary });
  const { store } = memoryStore();
  await writeGenerations(store, makeEncryptedBackup(a, recoveryValuesOf(key), { now: T0.getTime() }));

  const b = await createTestDb();
  const found = await findCloudBackup(store);
  assert.equal(found?.createdAt, T0.getTime());
  const restored = restoreEncryptedBackup(b, found!.bytes, formatRecoveryKey(key));
  assert.deepEqual(restored.profile, { name: "Ama", baseCurrency: "GHS", color: "#3366aa", icon: "user" });
  assert.equal(getProfile(b), null, "the app opens once the profile is set up, after the link offer");
  setupRestoredProfile(b, restored.profile!);
  assert.deepEqual(listAccounts(b).map((x) => x.name), ["Wave"]);
  assert.equal(listCategories(b).length, listCategories(a).length, "setup seeds no second set of categories");
  const p = getProfile(b);
  assert.deepEqual([p?.name, p?.baseCurrency, p?.color, p?.icon], ["Ama", "GHS", "#3366aa", "user"], "the backup's look comes back too");
});

test("an empty cloud folder has no backup", async () => {
  assert.equal(await findCloudBackup(memoryStore().store), null);
});

test("cloud errors are named as M39b shows them", () => {
  const err = (code: string, message = "x") => Object.assign(new Error(message), { code });
  assert.equal(classifyCloudError(err("quota")).kind, "quota");
  assert.equal(classifyCloudError(err("ERR_QUOTA_EXCEEDED")).kind, "quota");
  assert.equal(classifyCloudError(err("ERR_WRITE_ERROR", "Couldn’t write (NSFileWriteOutOfSpaceError)")).kind, "quota");
  assert.equal(classifyCloudError(err("signed_out")).kind, "signed_out");
  assert.equal(classifyCloudError(err("ERR_NETWORK_ERROR")).kind, "unavailable");
  // Google Drive (#36): no token, a refused token, Drive's own quota and rate limits.
  assert.equal(classifyCloudError(err("ERR_ACCESS_TOKEN_MISSING")).kind, "signed_out");
  assert.equal(classifyCloudError(err("ERR_AUTHENTICATION_FAILED")).kind, "signed_out");
  assert.equal(classifyCloudError(err("ERR_QUOTA_EXCEEDED", "The user's Drive storage quota has been exceeded.")).kind, "quota");
  assert.equal(classifyCloudError(err("ERR_RATE_LIMITED")).kind, "unavailable");
  assert.deepEqual(classifyCloudError(err("ERR_UNKNOWN", "boom")), { kind: "other", message: "boom" });
});

test("the Google account a sign-in returned shows on the status, and a switch replaces it", async () => {
  const { db } = await ledger();
  recordCloudAccount(db, "ama@example.com");
  assert.equal(cloudBackupStatus(db).account, "ama@example.com");
  recordCloudAccount(db, "kofi@example.com");
  assert.equal(cloudBackupStatus(db).account, "kofi@example.com");
  recordCloudAccount(db, null);
  assert.equal(cloudBackupStatus(db).account, null);
});

test("a Drive write is uploaded when it returns: written and good together, never waiting", async () => {
  const { db } = await ledger();
  recordCloudWritten(db, dataVersion(db), T0);
  recordCloudUploaded(db);
  const s = cloudBackupStatus(db);
  assert.equal(s.goodAt, T0.toISOString());
  assert.equal(s.waiting, false);
});
