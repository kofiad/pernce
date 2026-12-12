// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { setV2State } from "../sync/v2/store";
import { createAccount } from "./accounts";
import { backupDue, dataVersion, lastEncryptedBackup, lastExportStarted, recordEncryptedBackup, recordExportStarted, snoozeBackupReminder } from "./backupReminder";
import type { DB } from "./db";
import { setupProfile } from "./profile";
import { createTestDb } from "./test-utils";
import { createTransaction, deleteTransaction } from "./transactions";

const START = new Date("2026-09-01T12:00:00.000Z");
const day = (n: number) => new Date(START.getTime() + n * 86_400_000);

/** `n` transactions, all added on day 0. */
async function withTransactions(n: number) {
  const db = await createTestDb();
  setupProfile(db, { name: "Ama", baseCurrency: "USD" });
  const acc = createAccount(db, { name: "Cash", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  const ids = Array.from({ length: n }, () => add(db, acc));
  db.run(sql`update transactions set created_at = ${START.toISOString()}`);
  return { db, acc, ids };
}

const add = (db: DB, accountId: string) =>
  createTransaction(db, { type: "expense", accountId, amount: 100, occurredAt: "2026-09-01" });

test("a backup is due 30 days after the first of at least 10 live transactions", async () => {
  const { db, ids } = await withTransactions(10);
  assert.equal(backupDue(db, day(29.9)), false);
  assert.equal(backupDue(db, day(30)), true);
  deleteTransaction(db, ids[0]);
  assert.equal(backupDue(db, day(30)), false, "nine left");
});

test("after an export it's due again only once something changed and 30 days passed", async () => {
  const { db, acc } = await withTransactions(10);
  recordExportStarted(db, dataVersion(db), day(40));
  assert.equal(lastExportStarted(db), day(40).toISOString());
  assert.equal(backupDue(db, day(400)), false, "nothing changed");
  add(db, acc);
  assert.equal(backupDue(db, day(69.9)), false);
  assert.equal(backupDue(db, day(70)), true);
});

test("a change made while the file was being shared isn't counted as exported", async () => {
  const { db, acc } = await withTransactions(10);
  const version = dataVersion(db);
  add(db, acc);
  recordExportStarted(db, version, day(40));
  assert.equal(backupDue(db, day(70)), true);
});

test("Not now hides it for 7 days, and an export ends that", async () => {
  const { db, acc } = await withTransactions(10);
  snoozeBackupReminder(db, day(30));
  assert.equal(backupDue(db, day(36.9)), false);
  assert.equal(backupDue(db, day(37)), true);
  snoozeBackupReminder(db, day(37));
  recordExportStarted(db, dataVersion(db), day(38));
  add(db, acc);
  assert.equal(backupDue(db, day(68)), true);
});

test("no reminder while sync is on; logged out, reset or paused, the data is only here", async () => {
  const { db } = await withTransactions(10);
  setV2State(db, "on");
  assert.equal(backupDue(db, day(60)), false);
  for (const state of ["removed", "account_reset", "keys_untrusted", "keys_expired", null] as const) {
    setV2State(db, state);
    assert.equal(backupDue(db, day(60)), true, String(state));
  }
});

test("times in the future (the clock was changed) don't silence it for good", async () => {
  const { db, acc } = await withTransactions(10);
  recordExportStarted(db, dataVersion(db), day(4000));
  snoozeBackupReminder(db, day(4000));
  add(db, acc);
  assert.equal(backupDue(db, day(60)), true);
});

test("an encrypted backup counts as an export: it clears the reminder and records its time", async () => {
  const { db, acc } = await withTransactions(10);
  assert.equal(lastEncryptedBackup(db), null);
  assert.equal(backupDue(db, day(30)), true);

  recordEncryptedBackup(db, dataVersion(db), day(30));
  assert.equal(lastEncryptedBackup(db), day(30).toISOString());
  assert.equal(lastExportStarted(db), day(30).toISOString(), "also counts as an export");
  assert.equal(backupDue(db, day(400)), false, "nothing changed since the backup");

  add(db, acc);
  assert.equal(backupDue(db, day(400)), true, "due again after a change and 30 days");
});
