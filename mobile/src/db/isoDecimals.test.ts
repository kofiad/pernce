// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { CURRENCIES, fromLegacyMinor, precisionChanged } from "@pernce/core";
import { listAccounts } from "../data/accounts";
import type { DB } from "../data/db";
import { setupProfile } from "../data/profile";
import { createTestDb, migrateTestDb } from "../data/test-utils";
import { getTransaction } from "../data/transactions";
import { migrations } from "./migrations";

/** Migration 0005: the 3-decimal currencies get their third decimal. */
const BEFORE = 5;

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
/** Values that are only safe when nothing multiplies them. */
const valuesFor = (code: string) => (precisionChanged(code) ? SIGNED : [...SIGNED, SAFE, -SAFE]);

test("the SQL gives exactly what core does, for every field in all 153 currencies", async () => {
  const db = await createTestDb(BEFORE);
  for (const { code } of CURRENCIES) {
    valuesFor(code).forEach((v, i) => {
      account(db, `${code}/${i}`, code, v);
      transaction(db, `${code}/${i}`, "a", code, { amount: v, fee: v, received: v, receivedIn: code, type: "transfer", to: "b" });
      budget(db, `${code}/${i}`, code, v);
    });
  }
  await migrateTestDb(db);
  const read = (field: string, table: string) =>
    new Map((db.all(sql.raw(`select id, ${field} as v from ${table}`)) as { id: string; v: number }[]).map((r) => [r.id, r.v]));
  const columns = [
    ["opening_balance", "accounts"],
    ["amount", "transactions"],
    ["fee", "transactions"],
    ["transfer_amount", "transactions"],
    ["amount", "budgets"],
  ] as const;
  let checked = 0;
  for (const [column, table] of columns) {
    const got = read(column, table);
    for (const { code } of CURRENCIES) {
      valuesFor(code).forEach((v, i) => {
        const expected = fromLegacyMinor(v, code, "two-decimals");
        assert.equal(got.get(`${code}/${i}`), expected, `${table}.${column} ${v} ${code}`);
        // Nothing is ever rounded: only the 3-decimal currencies change, x 10.
        assert.equal(expected, precisionChanged(code) ? v * 10 || 0 : v);
        checked++;
      });
    }
  }
  assert.ok(checked > 20_000, `${checked} checked`);
});

test("each side of a transfer follows its own currency, yen keep their cents, deleted rows convert, updated_at stays", async () => {
  const db = await createTestDb(BEFORE);
  setupProfile(db, { baseCurrency: "USD" });
  account(db, "usd", "USD", 500_00);
  account(db, "jpy", "JPY", -1050);
  account(db, "kwd", "KWD", 1_23);
  account(db, "xof", "XOF", 1500_50);
  account(db, "gone", "KWD", 150, 1);
  transaction(db, "usd-jpy", "usd", "USD", { type: "transfer", to: "jpy", amount: 10_55, fee: 1_25, received: 1500_55, receivedIn: "JPY" });
  transaction(db, "jpy-kwd", "jpy", "JPY", { type: "transfer", to: "kwd", amount: 1000_49, fee: 49, received: 2_05, receivedIn: "KWD" });
  transaction(db, "kwd-usd", "kwd", "KWD", { type: "transfer", to: "usd", amount: 1_00, fee: 1, received: 3_25, receivedIn: "USD" });
  transaction(db, "deleted", "kwd", "KWD", { amount: 99_50, deleted: 1 });
  budget(db, "b", "KWD", 30);
  budget(db, "y", "JPY", 30);
  await migrateTestDb(db);

  const tx = (id: string) => db.all(sql`select amount, fee, transfer_amount as received, updated_at as u from transactions where id = ${id}`)[0];
  assert.deepEqual({ ...(tx("usd-jpy") as object) }, { amount: 10_55, fee: 1_25, received: 1500_55, u: HLC });
  assert.deepEqual({ ...(tx("jpy-kwd") as object) }, { amount: 1000_49, fee: 49, received: 2_050, u: HLC });
  assert.deepEqual({ ...(tx("kwd-usd") as object) }, { amount: 1_000, fee: 10, received: 3_25, u: HLC });
  assert.deepEqual({ ...(tx("deleted") as object) }, { amount: 995_00, fee: 0, received: null, u: HLC });
  assert.deepEqual(
    db.all(sql`select id, opening_balance as v from accounts order by id`).map((r) => Object.values(r as object)),
    [["gone", 1_500], ["jpy", -1050], ["kwd", 1_230], ["usd", 500_00], ["xof", 1500_50]],
  );
  assert.deepEqual(
    db.all(sql`select id, amount from budgets order by id`).map((r) => Object.values(r as object)),
    [["b", 300], ["y", 30]],
  );
  // JPY: -10.50 + 1500.55 - 1000.49 - 0.49 = 489.07, to the cent. KWD: 1.230 + 2.050 - 1.000 - 0.010.
  const balance = (id: string) => listAccounts(db).find((a) => a.id === id)!.balance;
  assert.deepEqual([balance("jpy"), balance("kwd")], [489_07, 2_270]);
});

test("an amount that can't be converted stops it, and nothing changes", async () => {
  const cases: [string, (db: DB) => void][] = [
    ["KWD past the limit once multiplied", (db) => account(db, "bad", "KWD", 900719925474100)],
    ["negative KWD", (db) => account(db, "bad", "KWD", -900719925474100)],
    ["SQLite's smallest integer, which abs() can't take", (db) => account(db, "bad", "KWD", -9223372036854775808n)],
    ["a fraction", (db) => transaction(db, "bad", "kwd", "KWD", { amount: 10.5 })],
    ["a fee", (db) => transaction(db, "bad", "kwd", "KWD", { amount: 1, fee: 900719925474100 })],
    ["what a transfer received", (db) => transaction(db, "bad", "usd", "USD", { type: "transfer", to: "x", amount: 1, received: 900719925474100, receivedIn: "KWD" })],
    ["a budget", (db) => budget(db, "bad", "KWD", 900719925474100)],
  ];
  for (const [name, add] of cases) {
    const db = await createTestDb(BEFORE);
    account(db, "jpy", "JPY", 150);
    account(db, "kwd", "KWD", 1_23);
    budget(db, "b", "KWD", 250);
    add(db);
    const text = () => all(db, sql`select id, cast(opening_balance as text) as v, updated_at from accounts order by id`)
      .concat(all(db, sql`select id, cast(amount as text) as a, cast(fee as text) as f, cast(transfer_amount as text) as t from transactions`))
      .concat(all(db, sql`select id, cast(amount as text) as a from budgets`));
    const before = text();
    await assert.rejects(
      migrateTestDb(db),
      (e: Error) => /an_amount_is_too_large_to_convert/.test(`${e.message} ${(e.cause as Error | undefined)?.message}`),
      name,
    );
    assert.deepEqual(text(), before, name);
    assert.equal(all(db, sql`select 1 from sqlite_master where name = '__iso_decimals_check'`).length, 0, name);
    await assert.rejects(migrateTestDb(db), /./, "and again next time");
  }
});

test("whole-unit amounts that can't be held exactly don't stop it: they aren't touched", async () => {
  const db = await createTestDb(BEFORE);
  transaction(db, "big", "jpy", "JPY", { amount: 9007199254740992n });
  transaction(db, "fraction", "jpy", "JPY", { amount: 10.5 });
  await migrateTestDb(db);
  assert.deepEqual(
    all(db, sql`select id, cast(amount as text) as a from transactions order by id`).map((r) => Object.values(r as object)),
    [["big", "9007199254740992"], ["fraction", "10.5"]],
  );
});

test("a failure half way through converting undoes everything", async () => {
  const db = await createTestDb(BEFORE);
  account(db, "kwd", "KWD", 1_23);
  transaction(db, "t", "kwd", "KWD", { amount: 250 });
  budget(db, "b", "KWD", 250);
  const before = dump(db);
  // Budgets are converted last.
  db.run(sql`create trigger broken before update on budgets begin select raise(abort, 'disk full'); end`);
  await assert.rejects(migrateTestDb(db));
  assert.deepEqual(dump(db), before);
  db.run(sql`drop trigger broken`);
  await migrateTestDb(db);
  assert.equal(getTransaction(db, "t")!.amount, 2_500);
});

test("upgrades from every earlier version", async () => {
  // The conversion is the migration right after every version it upgrades from.
  assert.equal(migrations.journal.entries[BEFORE].tag, "0005_iso_decimals");
  for (let from = 1; from <= BEFORE; from++) {
    const db = await createTestDb(from);
    account(db, "jpy", "JPY", 100_55);
    account(db, "kwd", "KWD", 1_23);
    // Whole francs until migration 0002.
    account(db, "xof", "XOF", from <= 2 ? 1500 : 1500_00);
    await migrateTestDb(db);
    assert.deepEqual(
      db.all(sql`select id, opening_balance as v from accounts order by id`).map((r) => Object.values(r as object)),
      [["jpy", 100_55], ["kwd", 1_230], ["xof", 1500_00]],
      `from ${from}`,
    );
  }
  // And it runs once.
  const db = await createTestDb(BEFORE);
  account(db, "kwd", "KWD", 1_23);
  await migrateTestDb(db);
  await migrateTestDb(db);
  assert.equal(listAccounts(db)[0]?.openingBalance, 1_230);
});
