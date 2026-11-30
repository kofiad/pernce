import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { CURRENCIES, currencyDecimals, fromLegacyMinor, parseCSV } from "@pernce/core";
import { listAccounts, updateAccount } from "../data/accounts";
import type { DB } from "../data/db";
import { deleteAllLocalData, exportBackup } from "../data/backup";
import { setupProfile } from "../data/profile";
import {
  exportOriginalAmountsCsv,
  markRoundingReviewed,
  roundedAmounts,
  roundedBalances,
  roundingReviewPending,
} from "../data/precision";
import { createTestDb, migrateTestDb } from "../data/test-utils";
import { createTransaction, deleteTransaction, getTransaction } from "../data/transactions";
import { migrations } from "./migrations";

/** Migration 0006: currencies get their ISO decimals. */
const BEFORE = 6;

const HLC = "1790000000000-0000-old";
const account = (db: DB, id: string, currency: string, opening: number | bigint = 0, deleted = 0) =>
  db.run(sql`insert into accounts (id, created_at, updated_at, deleted, name, type, currency, color, opening_balance, archived)
    values (${id}, 'x', ${HLC}, ${deleted}, ${id}, 'cash', ${currency}, 'primary', ${opening}, 0)`);
type Tx = { type?: string; to?: string | null; amount: number | bigint; fee?: number; received?: number | null; receivedIn?: string | null; deleted?: number };
const transaction = (db: DB, id: string, from: string, currency: string, t: Tx) =>
  db.run(sql`insert into transactions (id, created_at, updated_at, deleted, account_id, transfer_account_id, type, amount, currency, transfer_amount, transfer_currency, fee, note, occurred_at)
    values (${id}, 'x', ${HLC}, ${t.deleted ?? 0}, ${from}, ${t.to ?? null}, ${t.type ?? "expense"}, ${t.amount}, ${currency}, ${t.received ?? null}, ${t.receivedIn ?? null}, ${t.fee ?? 0}, ${`note ${id}`}, '2026-09-01')`);
const budget = (db: DB, id: string, currency: string, amount: number, period = "2026-09-01") =>
  db.run(sql`insert into budgets (id, created_at, updated_at, deleted, category_id, period, amount, currency)
    values (${id}, 'x', ${HLC}, 0, ${`cat-${id}`}, ${period}, ${amount}, ${currency})`);
const all = (db: DB, query: ReturnType<typeof sql>) => db.all(query) as unknown[];
const dump = (db: DB) => [
  all(db, sql`select * from accounts order by id`),
  all(db, sql`select * from transactions order by id`),
  all(db, sql`select * from budgets order by id`),
];

const SAFE = Number.MAX_SAFE_INTEGER;
const VALUES = [0, 1, 20, 49, 50, 51, 99, 100, 101, 149, 150, 199, 250, 10055, 12345678, 900719925474099];
const SIGNED = [...VALUES, ...VALUES.slice(1).map((v) => -v)];

test("the SQL gives exactly what core does, for every field in all 153 currencies", async () => {
  const db = await createTestDb(BEFORE);
  for (const { code } of CURRENCIES) {
    const values = currencyDecimals(code) === 0 ? [...SIGNED, SAFE, -SAFE] : SIGNED;
    values.forEach((v, i) => {
      account(db, `${code}/${i}`, code, v);
      transaction(db, `${code}/${i}`, "a", code, { amount: v, fee: v, received: v, receivedIn: code, type: "transfer", to: "b" });
      budget(db, `${code}/${i}`, code, v);
    });
  }
  await migrateTestDb(db);
  const read = (field: string, table: string) =>
    new Map((db.all(sql.raw(`select id, ${field} as v from ${table}`)) as { id: string; v: number }[]).map((r) => [r.id, r.v]));
  const columns = [
    ["opening_balance", "accounts", false],
    ["amount", "transactions", true],
    ["fee", "transactions", false],
    ["transfer_amount", "transactions", true],
    ["amount", "budgets", true],
  ] as const;
  let checked = 0;
  for (const [column, table, positive] of columns) {
    const got = read(column, table);
    for (const { code } of CURRENCIES) {
      const values = currencyDecimals(code) === 0 ? [...SIGNED, SAFE, -SAFE] : SIGNED;
      values.forEach((v, i) => {
        assert.equal(got.get(`${code}/${i}`), fromLegacyMinor(v, code, "two-decimals", { positive }), `${table}.${column} ${v} ${code}`);
        checked++;
      });
    }
  }
  assert.ok(checked > 20_000, `${checked} checked`);
});

test("each side of a transfer follows its own currency, deleted rows convert, and updated_at stays", async () => {
  const db = await createTestDb(BEFORE);
  setupProfile(db, { baseCurrency: "USD" });
  account(db, "usd", "USD", 500_00);
  account(db, "jpy", "JPY", -1050);
  account(db, "kwd", "KWD", 1_23);
  account(db, "xof", "XOF", 1500_50);
  account(db, "gone", "JPY", 150, 1);
  transaction(db, "usd-jpy", "usd", "USD", { type: "transfer", to: "jpy", amount: 10_55, fee: 1_25, received: 1500_55, receivedIn: "JPY" });
  transaction(db, "jpy-kwd", "jpy", "JPY", { type: "transfer", to: "kwd", amount: 1000_49, fee: 49, received: 2_05, receivedIn: "KWD" });
  transaction(db, "jpy-jpy", "jpy", "JPY", { type: "transfer", to: "gone", amount: 20, received: 20, receivedIn: "JPY" });
  transaction(db, "deleted", "jpy", "JPY", { amount: 99_50, deleted: 1 });
  budget(db, "b", "JPY", 30);
  await migrateTestDb(db);

  const tx = (id: string) => db.all(sql`select amount, fee, transfer_amount as received, updated_at as u from transactions where id = ${id}`)[0];
  assert.deepEqual({ ...(tx("usd-jpy") as object) }, { amount: 10_55, fee: 1_25, received: 1501, u: HLC });
  assert.deepEqual({ ...(tx("jpy-kwd") as object) }, { amount: 1000, fee: 0, received: 2_050, u: HLC });
  assert.deepEqual({ ...(tx("jpy-jpy") as object) }, { amount: 1, fee: 0, received: 1, u: HLC }, "both sides alike");
  assert.deepEqual({ ...(tx("deleted") as object) }, { amount: 100, fee: 0, received: null, u: HLC });
  assert.deepEqual(
    db.all(sql`select id, opening_balance as v from accounts order by id`).map((r) => Object.values(r as object)),
    [["gone", 2], ["jpy", -11], ["kwd", 1_230], ["usd", 500_00], ["xof", 1500_50]],
  );
  assert.equal(Object.values(db.all(sql`select amount from budgets`)[0] as object)[0], 1);

  // The list has what was rounded, and only that.
  const { count, shown } = roundedAmounts(db);
  assert.equal(count, shown.length);
  assert.deepEqual(
    shown.map((c) => [c.rowId, c.field, c.before, c.after]),
    [
      ["jpy", "openingBalance", "-10.50", "-11"],
      ["b", "amount", "0.30", "1"],
      ["jpy-jpy", "amount", "0.20", "1"],
      ["jpy-jpy", "transferAmount", "0.20", "1"],
      ["jpy-kwd", "amount", "1000.49", "1000"],
      ["jpy-kwd", "fee", "0.49", "0"],
      ["usd-jpy", "transferAmount", "1500.55", "1501"],
    ],
  );
  assert.equal(shown.at(-1)!.account, "jpy", "the account that received it");
  assert.equal(shown.at(-1)!.name, "note usd-jpy");
  assert.equal(roundingReviewPending(db), true);

  // JPY: -10.50 + 1500.55 - 1000.49 - 0.49 - 0.20 = 488.87, and now -11 + 1501 - 1000 - 0 - 1 = 489.
  const balances = roundedBalances(db);
  assert.deepEqual(balances.map((b) => [b.accountId, b.before, b.after]), [["jpy", "488.87", "489"]]);
  assert.equal(listAccounts(db).find((a) => a.id === "jpy")!.balance, balances[0].newBalance, "what the app shows");
});

test("the review: once, with a CSV of every original amount, until local data is deleted", async () => {
  const db = await createTestDb(BEFORE);
  setupProfile(db, { baseCurrency: "USD" });
  account(db, "jpy", "JPY", -1050);
  transaction(db, "t", "jpy", "JPY", { amount: 100_55 });
  transaction(db, "old", "jpy", "JPY", { amount: 9_99, deleted: 1 });
  await migrateTestDb(db);
  const before = roundedBalances(db);

  markRoundingReviewed(db);
  assert.equal(roundingReviewPending(db), false);
  await migrateTestDb(db);
  assert.equal(roundingReviewPending(db), false, "the migration runs once");
  assert.equal(getTransaction(db, "t")!.amount, 101);

  // Later edits don't change what it says.
  updateAccount(db, "jpy", { name: "Renamed", type: "cash", currency: "JPY", color: "primary", openingBalance: 5 });
  createTransaction(db, { type: "income", accountId: "jpy", amount: 7, occurredAt: "2026-10-01" });
  deleteTransaction(db, "t");
  assert.deepEqual(roundedBalances(db).map((b) => [b.before, b.after]), before.map((b) => [b.before, b.after]));
  assert.equal(roundedAmounts(db).count, 2, "not the one that was already deleted");

  const [header, ...rows] = parseCSV(exportOriginalAmountsCsv(db));
  const value = (row: string[], column: string) => row[header.indexOf(column)];
  assert.deepEqual(
    rows.map((r) => ["id", "original_amount", "original_hundredths", "new_amount", "deleted"].map((c) => value(r, c))),
    [["jpy", "-10.5", "-1050", "-11", "no"], ["old", "9.99", "999", "10", "yes"], ["t", "100.55", "10055", "101", "no"]],
  );
  assert.ok(!JSON.stringify(exportBackup(db)).includes("10055"));

  deleteAllLocalData(db);
  assert.deepEqual([roundedAmounts(db).count, roundedBalances(db).length, roundingReviewPending(db)], [0, 0, false]);
});

test("nothing to review: no changed currency, whole amounts, or only deleted rows", async () => {
  const db = await createTestDb(BEFORE);
  account(db, "usd", "USD", 1_23);
  account(db, "kwd", "KWD", 1_23);
  account(db, "jpy", "JPY", 100_00);
  transaction(db, "whole", "jpy", "JPY", { amount: 5_00 });
  transaction(db, "deleted", "jpy", "JPY", { amount: 5_55, deleted: 1 });
  await migrateTestDb(db);
  assert.deepEqual([roundedAmounts(db).count, roundedBalances(db), roundingReviewPending(db)], [0, [], false]);
  assert.equal(roundingReviewPending(await createTestDb()), false, "a new install");
});

test("rounding that cancels out isn't listed as a changed balance", async () => {
  const db = await createTestDb(BEFORE);
  account(db, "jpy", "JPY", 100_50);
  transaction(db, "t", "jpy", "JPY", { amount: 50 });
  await migrateTestDb(db);
  assert.equal(roundedAmounts(db).count, 2);
  assert.deepEqual(roundedBalances(db), []);
});

test("an amount that can't be converted stops it, and nothing changes", async () => {
  const cases: [string, (db: DB) => void][] = [
    ["KWD past the limit once multiplied", (db) => account(db, "bad", "KWD", 900719925474100)],
    ["negative KWD", (db) => account(db, "bad", "KWD", -900719925474100)],
    ["JPY that isn't safe already", (db) => transaction(db, "bad", "jpy", "JPY", { amount: 9007199254740992n })],
    ["SQLite's smallest integer, which abs() can't take", (db) => account(db, "bad", "JPY", -9223372036854775808n)],
    ["a fraction", (db) => transaction(db, "bad", "jpy", "JPY", { amount: 10.5 })],
    ["what a transfer received", (db) => transaction(db, "bad", "usd", "USD", { type: "transfer", to: "x", amount: 1, received: 900719925474100, receivedIn: "KWD" })],
  ];
  for (const [name, add] of cases) {
    const db = await createTestDb(BEFORE);
    account(db, "jpy", "JPY", 150);
    account(db, "kwd", "KWD", 1_23);
    budget(db, "b", "JPY", 250);
    add(db);
    const text = () => all(db, sql`select id, cast(opening_balance as text) as v, updated_at from accounts order by id`)
      .concat(all(db, sql`select id, cast(amount as text) as a, cast(transfer_amount as text) as t from transactions`))
      .concat(all(db, sql`select id, cast(amount as text) as a from budgets`));
    const before = text();
    await assert.rejects(
      migrateTestDb(db),
      (e: Error) => /an_amount_is_too_large_to_convert/.test(`${e.message} ${(e.cause as Error | undefined)?.message}`),
      name,
    );
    assert.deepEqual(text(), before, name);
    assert.equal(all(db, sql`select 1 from sqlite_master where name = '__iso_decimals_check'`).length, 0, name);
    assert.equal(all(db, sql`select * from precision_changes`).length, 0, name);
    await assert.rejects(migrateTestDb(db), /./, "and again next time");
  }
});

test("a failure half way through converting undoes everything", async () => {
  const db = await createTestDb(BEFORE);
  account(db, "jpy", "JPY", 150);
  account(db, "kwd", "KWD", 1_23);
  transaction(db, "t", "jpy", "JPY", { amount: 250 });
  budget(db, "b", "JPY", 250);
  const before = dump(db);
  // Budgets are converted last.
  db.run(sql`create trigger broken before update on budgets begin select raise(abort, 'disk full'); end`);
  await assert.rejects(migrateTestDb(db));
  assert.deepEqual(dump(db), before);
  assert.equal(all(db, sql`select * from precision_changes`).length, 0);
  db.run(sql`drop trigger broken`);
  await migrateTestDb(db);
  assert.equal(getTransaction(db, "t")!.amount, 3);
});

test("upgrades from every earlier version", async () => {
  assert.equal(migrations.journal.entries.length, BEFORE + 1);
  for (let from = 1; from <= BEFORE; from++) {
    const db = await createTestDb(from);
    account(db, "jpy", "JPY", 100_55);
    account(db, "kwd", "KWD", 1_23);
    // Whole francs until migration 0002.
    account(db, "xof", "XOF", from <= 2 ? 1500 : 1500_00);
    await migrateTestDb(db);
    assert.deepEqual(
      db.all(sql`select id, opening_balance as v from accounts order by id`).map((r) => Object.values(r as object)),
      [["jpy", 101], ["kwd", 1_230], ["xof", 1500_00]],
      `from ${from}`,
    );
    assert.equal(roundedAmounts(db).count, 1, `from ${from}`);
  }
});

test("two devices with different unsynced rows convert the ones they share alike", async () => {
  const rows = async (extra: boolean) => {
    const db = await createTestDb(BEFORE);
    account(db, "jpy", "JPY", 1050);
    for (let i = 0; i < 50; i++) transaction(db, `t${i}`, "jpy", "JPY", { amount: 50 + i * 37 });
    if (extra) transaction(db, "zz-unsynced", "jpy", "JPY", { amount: 12_34 });
    await migrateTestDb(db);
    db.run(sql`delete from transactions where id = 'zz-unsynced'`);
    return dump(db);
  };
  assert.deepEqual(await rows(true), await rows(false));
});
