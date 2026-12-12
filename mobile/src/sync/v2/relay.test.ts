// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { BATCH_SIZE_BUCKETS, CURRENCIES, DEFAULT_CATEGORIES, SEAL_OVERHEAD, parseBatch, utf8Encode, type RelayRecord, type SyncCollection } from "@pernce/core";
import * as schema from "../../db/schema";
import { createAccount, getAccountWithBalance, listAccounts, updateAccount } from "../../data/accounts";
import { budgetsForMonth, setBudget } from "../../data/budgets";
import { listCategories, updateCategory } from "../../data/categories";
import { PAGE_ROWS, type DB } from "../../data/db";
import { setMeta, stamp } from "../../data/meta";
import { getProfile, setupProfile } from "../../data/profile";
import { getRates, setRateOverride } from "../../data/rates";
import { createTestDb, migrateTestDb } from "../../data/test-utils";
import { createTransaction, deleteTransaction, getTransaction, listTransactions, updateTransaction } from "../../data/transactions";
import { countOutbox, hasOutbox } from "../outbox";
import { applyRecords, fillOutbox, retryQuarantine, snapshotRecords } from "./relay";
import { dropQueued, getOwnChain, queuedBatches } from "./store";

/** The v2 data path without a server or crypto: rows → batches
 * (fillOutbox, the real encoding) → another device's merge (applyRecords,
 * the code pullAll and handoffs use). The server, crypto and chains are
 * tested end to end in web/test-client. Ported from the v1 suite. */

type Device = { name: string; db: DB; id: string };

async function device(name: string, base?: string, db?: DB): Promise<Device> {
  const d = db ?? (await createTestDb());
  if (base) setupProfile(d, { name, baseCurrency: base });
  // Joining queues every local row once (account.ts queueEverything).
  setMeta(d, "sync_push_all", "1");
  return { name, db: d, id: randomUUID() };
}

/** Delivers `from`'s queued batches to every device in `to`. Returns how
 * many rows were too large to queue. */
function send(from: Device, ...to: Device[]): number {
  const tooLarge = fillOutbox(from.db, from.id);
  for (const q of queuedBatches(from.db, 10_000)) {
    const b = parseBatch(q.plaintext);
    for (const t of to) applyRecords(t.db, b.records);
    dropQueued(from.db, q.deviceSeq);
  }
  return tooLarge;
}
/** Until nothing is left to send either way. */
function exchange(...devices: Device[]) {
  for (let round = 0; round < 3; round++) for (const d of devices) send(d, ...devices.filter((x) => x !== d));
}

/** Everything a user can see, by id, for comparing two devices. */
function snapshot(db: DB) {
  return {
    profile: getProfile(db),
    accounts: listAccounts(db, { includeArchived: true }).map((a) => ({ id: a.id, name: a.name, balance: a.balance })),
    categories: listCategories(db, { includeArchived: true }).map((c) => ({ id: c.id, name: c.name, color: c.color })),
    transactions: listTransactions(db).map(({ updatedAt: _u, ...t }) => t),
    budgets: budgetsForMonth(db, new Date(2026, 9, 1)).map((b) => ({ id: b.id, categoryId: b.categoryId, amount: b.amount })),
    rates: CURRENCIES.map((c) => [c.code, getRates(db).on(c.code, null)]),
  };
}

const catId = (db: DB, name: string) => listCategories(db).find((c) => c.name === name)!.id;
const hlcAt = (offset: number) => `${1_790_000_000_000 + offset}-0000-other`;
const record = (collection: SyncCollection, id: string, hlc: string, payload: object | null): RelayRecord => ({
  collection,
  id,
  hlc,
  deleted: payload === null,
  payload: payload === null ? new Uint8Array(0) : utf8Encode(JSON.stringify(payload)),
});
const held = (db: DB) => db.select().from(schema.syncRelayQuarantine).all();
const TX = "aaaaaaaa-0000-4000-8000-0000000000aa";
const CAT = "aaaaaaaa-0000-4000-8000-0000000000cc";
const txPayload = (accountId: string, over: object = {}) => ({
  createdAt: "x",
  accountId,
  categoryId: null,
  transferAccountId: null,
  type: "expense",
  amount: 100,
  currency: "USD",
  transferAmount: null,
  transferCurrency: null,
  exchangeRate: null,
  fee: 0,
  note: null,
  occurredAt: "2026-10-01",
  cfaCentimes: true,
  ...over,
});

test("offline data from one device reaches a new one, by batches or by a handoff snapshot", async () => {
  const a = await device("A", "GHS");
  const usd = createAccount(a.db, { name: "Checking", type: "bank", currency: "USD", color: "primary", openingBalance: 100_00 });
  const xof = createAccount(a.db, { name: "Wave", type: "mobile_money", currency: "XOF", color: "accent-cyan", openingBalance: 5000_00 });
  createTransaction(a.db, { type: "expense", accountId: usd, categoryId: catId(a.db, "Groceries"), amount: 12_50, note: "Market", occurredAt: "2026-10-01" });
  createTransaction(a.db, { type: "transfer", accountId: usd, transferAccountId: xof, amount: 10_00, exchangeRate: 600, fee: 1_00, occurredAt: "2026-10-01" });
  setRateOverride(a.db, "GHS", 0.08);

  const b = await device("B");
  send(a, b);
  assert.deepEqual(snapshot(b.db), snapshot(a.db));
  assert.equal(getAccountWithBalance(b.db, xof)!.balance, 5000_00 + 6000_00);
  assert.equal(hasOutbox(a.db), false);
  // Joining queues every row once (harmless: last writer wins); after that
  // rows merged from elsewhere aren't sent back.
  send(b, a);
  assert.deepEqual(snapshot(a.db), snapshot(b.db));
  createAccount(a.db, { name: "Later", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  send(a, b);
  assert.equal(hasOutbox(b.db), false, "merged rows aren't sent back");

  const c = await device("C");
  applyRecords(c.db, snapshotRecords(a.db));
  assert.deepEqual(snapshot(c.db), snapshot(a.db));
});

test("yen and dinars reach another device exactly, and an older build's edit is converted there", async () => {
  const a = await device("A", "USD");
  const jpy = createAccount(a.db, { name: "Yen", type: "cash", currency: "JPY", color: "primary", openingBalance: 1000_55 });
  const kwd = createAccount(a.db, { name: "Dinar", type: "cash", currency: "KWD", color: "primary", openingBalance: 1_234 });
  createTransaction(a.db, { type: "transfer", accountId: jpy, transferAccountId: kwd, amount: 500_00, transferAmount: 1_005, fee: 3_00, occurredAt: "2026-10-01" });
  setBudget(a.db, { categoryId: catId(a.db, "Groceries"), period: "2026-10-01", amount: 5000_00, currency: "JPY" });
  const b = await device("B");
  send(a, b);
  assert.deepEqual(snapshot(b.db), snapshot(a.db));
  assert.equal(getAccountWithBalance(b.db, kwd)!.balance, 2_239);
  assert.equal(getAccountWithBalance(b.db, jpy)!.balance, 497_55);

  // An older build writes hundredths: KWD 1.23, then 100.55 yen.
  for (const d of [a, b]) applyRecords(d.db, [record("transaction", TX, hlcAt(1000), txPayload(kwd, { currency: "KWD", amount: 1_23 }))]);
  for (const d of [a, b]) assert.equal(getTransaction(d.db, TX)!.amount, 1_230);
  for (const d of [a, b]) applyRecords(d.db, [record("transaction", TX, hlcAt(2000), txPayload(jpy, { currency: "JPY", amount: 100_55 }))]);
  for (const d of [a, b]) assert.equal(getTransaction(d.db, TX)!.amount, 100_55);
  assert.equal(hasOutbox(a.db), false, "converting it isn't an edit: nothing is sent back");
});

test("a device upgraded with unsynced rows ends up the same as one that received them", async () => {
  const db = await createTestDb(5);
  setupProfile(db, { name: "A", baseCurrency: "USD" });
  db.run(sql`insert into accounts (id, created_at, updated_at, deleted, name, type, currency, color, opening_balance, archived)
    values ('eeeeeeee-0000-4000-8000-000000000001', 'x', ${stamp(db)}, 0, 'Dinar', 'cash', 'KWD', 'primary', 100050, 0)`);
  for (let i = 0; i < 20; i++) {
    db.run(sql`insert into transactions (id, created_at, updated_at, deleted, account_id, type, amount, currency, fee, occurred_at)
      values (${`eeeeeeee-0000-4000-9000-0000000000${10 + i}`}, 'x', ${stamp(db)}, 0, 'eeeeeeee-0000-4000-8000-000000000001', 'expense', ${50 + i * 37}, 'KWD', 0, '2026-10-01')`);
  }
  await migrateTestDb(db);
  const a = await device("A", undefined, db);
  const b = await device("B");
  send(a, b);
  assert.deepEqual(snapshot(b.db), snapshot(a.db));
});

test("offline edits on two devices merge; balances agree; tombstones win over older edits", async () => {
  const a = await device("A", "USD");
  const acc = createAccount(a.db, { name: "Checking", type: "bank", currency: "USD", color: "primary", openingBalance: 0 });
  const t1 = createTransaction(a.db, { type: "income", accountId: acc, amount: 500_00, occurredAt: "2026-10-01" });
  const t2 = createTransaction(a.db, { type: "expense", accountId: acc, amount: 20_00, occurredAt: "2026-10-01" });
  const b = await device("B");
  exchange(a, b);

  updateTransaction(b.db, t2, { type: "expense", accountId: acc, amount: 25_00, occurredAt: "2026-10-01" });
  await new Promise((r) => setTimeout(r, 2));
  deleteTransaction(a.db, t2);
  updateTransaction(a.db, t1, { type: "income", accountId: acc, amount: 600_00, occurredAt: "2026-10-01" });
  createTransaction(b.db, { type: "expense", accountId: acc, amount: 5_00, occurredAt: "2026-10-02" });
  updateAccount(b.db, acc, { name: "Main", type: "bank", currency: "USD", color: "primary", openingBalance: 10_00 });

  exchange(a, b);
  assert.deepEqual(snapshot(a.db), snapshot(b.db));
  assert.equal(getTransaction(a.db, t2), null, "the later delete beat the earlier edit");
  assert.equal(getAccountWithBalance(a.db, acc)!.balance, 10_00 + 600_00 - 5_00);
  assert.equal(b.db.select().from(schema.transactions).where(eq(schema.transactions.id, t2)).get()!.deleted, true);
});

test("two devices that each set up offline merge their default categories and budgets", async () => {
  const a = await device("A", "USD");
  const b = await device("B", "USD");
  const accA = createAccount(a.db, { name: "Cash", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  createTransaction(a.db, { type: "expense", accountId: accA, categoryId: catId(a.db, "Groceries"), amount: 9_00, occurredAt: "2026-10-03" });
  setBudget(a.db, { categoryId: catId(a.db, "Groceries"), period: "2026-10-01", amount: 300_00, currency: "USD" });
  setBudget(b.db, { categoryId: catId(b.db, "Groceries"), period: "2026-10-01", amount: 250_00, currency: "USD" });
  updateCategory(b.db, catId(b.db, "Transport"), { name: "Transport", color: "accent-pink", icon: "car", spendingType: "essential" });
  setRateOverride(a.db, "GHS", 0.08);
  setRateOverride(b.db, "GHS", 0.09);

  exchange(a, b);
  const sa = snapshot(a.db);
  assert.deepEqual(sa, snapshot(b.db));
  assert.equal(sa.categories.length, DEFAULT_CATEGORIES.length, "one of each default");
  assert.equal(sa.budgets.length, 1, "one Groceries budget for October");
  assert.equal(sa.transactions[0].categoryId, catId(a.db, "Groceries"), "references moved to the winner");
  assert.equal(a.db.select().from(schema.profile).where(eq(schema.profile.deleted, false)).all().length, 1);
  assert.equal(hasOutbox(a.db), false);
  assert.equal(hasOutbox(b.db), false);
});

test("rows that break the money rules are quarantined, not applied", async () => {
  const a = await device("A", "USD");
  const acc = createAccount(a.db, { name: "Cash", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  const res = applyRecords(a.db, [
    record("transaction", "aaaaaaaa-0000-4000-8000-000000000001", hlcAt(1), txPayload(acc, { type: "income", amount: 100, currency: "GHS" })),
    record("transaction", "aaaaaaaa-0000-4000-8000-000000000002", hlcAt(2), txPayload(acc, { type: "income", amount: -5 })),
    record("transaction", "aaaaaaaa-0000-4000-8000-000000000003", hlcAt(3), txPayload(acc, { type: "income", amount: 1.5 })),
    record("transaction", "aaaaaaaa-0000-4000-8000-000000000004", hlcAt(4), txPayload(acc, { type: "income", amount: 100 })),
  ]);
  assert.deepEqual(res, { applied: 1, rejected: 3 });
  assert.equal(getAccountWithBalance(a.db, acc)!.balance, 100);
  assert.equal(held(a.db).length, 3);
});

test("a quarantined record is applied once a later record fixes what was wrong", async () => {
  const a = await device("A", "USD");
  const acc = createAccount(a.db, { name: "Cash", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  const category = (kind: string) => ({ createdAt: "x", name: "Side work", kind, color: "stone", icon: "more", spendingType: null, sortOrder: 99, archived: false });
  applyRecords(a.db, [record("category", CAT, hlcAt(1000), category("income"))]);
  applyRecords(a.db, [record("transaction", TX, hlcAt(2000), txPayload(acc, { categoryId: CAT }))]);
  assert.match(held(a.db)[0].reason, /income category/);
  applyRecords(a.db, [record("category", CAT, hlcAt(3000), category("expense"))]);
  assert.equal(retryQuarantine(a.db), 1);
  assert.equal(held(a.db).length, 0);
  assert.equal(getAccountWithBalance(a.db, acc)!.balance, -100);
});

test("a newer write or delete replaces a quarantined one; an older one doesn't", async () => {
  const a = await device("A", "USD");
  const acc = createAccount(a.db, { name: "Cash", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  applyRecords(a.db, [record("transaction", TX, hlcAt(1000), txPayload(acc, { amount: -5 }))]);
  applyRecords(a.db, [record("transaction", TX, hlcAt(500), txPayload(acc, { amount: -7 }))]);
  assert.equal(held(a.db)[0].hlc, hlcAt(1000), "an older bad write doesn't replace a newer one");
  applyRecords(a.db, [record("transaction", TX, hlcAt(2000), null)]);
  assert.equal(held(a.db).length, 0, "a later tombstone settles it");
  assert.equal(getTransaction(a.db, TX), null);
});

test("an outbox bigger than one read page goes out in consecutive batches", async () => {
  const a = await device("A", "USD");
  const usd = createAccount(a.db, { name: "Checking", type: "bank", currency: "USD", color: "primary", openingBalance: 0 });
  const n = 2 * PAGE_ROWS + 5;
  for (let i = 0; i < n; i++) createTransaction(a.db, { type: "expense", accountId: usd, categoryId: catId(a.db, "Groceries"), amount: 100 + i, occurredAt: "2026-10-01" });
  assert.ok(countOutbox(a.db) >= n + 1);
  fillOutbox(a.db, a.id);
  const queued = queuedBatches(a.db, 10_000);
  for (const q of queued) assert.ok(BATCH_SIZE_BUCKETS.includes(q.plaintext.length + SEAL_OVERHEAD), "every batch is padded to a size bucket");
  const batches = queued.map((q) => parseBatch(q.plaintext));
  assert.ok(batches.length > 1);
  assert.deepEqual(batches.map((b) => b.deviceSeq), batches.map((_, i) => i + 1), "deviceSeq counts up with no gaps");
  assert.equal(getOwnChain(a.db)!.deviceSeq, batches.length);
  assert.equal(countOutbox(a.db), 0, "the push mark moved with the queue");
  const b = await device("B");
  for (const batch of batches) applyRecords(b.db, batch.records);
  assert.equal(listTransactions(b.db).length, n);
});

test("a row too large for a batch is reported, doesn't hold up others, and goes once it fits", async () => {
  const a = await device("A", "USD");
  const acc = createAccount(a.db, { name: "Cash", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  const draft = { type: "expense" as const, accountId: acc, amount: 100, occurredAt: "2026-10-01" };
  const big = createTransaction(a.db, { ...draft, note: "x".repeat(70_000) });
  const small = createTransaction(a.db, { ...draft, note: "fine" });
  const b = await device("B");
  assert.equal(send(a, b), 1);
  assert.ok(getTransaction(b.db, small) && !getTransaction(b.db, big));
  assert.equal(send(a, b), 1, "reported on every run until it fits");
  updateTransaction(a.db, big, { ...draft, note: "short" });
  assert.equal(send(a, b), 0);
  assert.equal(getTransaction(b.db, big)!.note, "short");
});
