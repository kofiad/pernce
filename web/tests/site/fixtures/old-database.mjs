// SPDX-License-Identifier: AGPL-3.0-only
// Writes a database as the app saved it after migrations 0000 to 0004 (before
// the 3-decimal currencies got their third decimal), for iso-decimals.spec.ts:
//   node old-database.mjs <file> '{"accounts": [...], "expenses": [...]}'
// Its own process because web's @types/node is too old to know node:sqlite.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BEFORE = 5;
const HLC = "1790000000000-0000-old";
const drizzle = join(import.meta.dirname, "../../../../mobile/drizzle");
const [file, rows] = process.argv.slice(2);
const { accounts = [], expenses = [] } = JSON.parse(rows);

const db = new DatabaseSync(file);
const { entries } = JSON.parse(readFileSync(join(drizzle, "meta/_journal.json"), "utf8"));
// What drizzle's migrator keeps, so the app applies only the later ones.
db.exec("create table __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)");
for (const { tag, when } of entries.slice(0, BEFORE)) {
  db.exec(readFileSync(join(drizzle, `${tag}.sql`), "utf8"));
  db.prepare("insert into __drizzle_migrations (hash, created_at) values ('', ?)").run(when);
}
db.prepare(
  `insert into profile (id, created_at, updated_at, deleted, name, base_currency, color)
   values ('p', 'x', ?, 0, 'Ama', 'JPY', 'primary')`,
).run(HLC);
for (const { id, currency, opening } of accounts) {
  db.prepare(
    `insert into accounts (id, created_at, updated_at, deleted, name, type, currency, color, opening_balance, archived)
     values (?, 'x', ?, 0, ?, 'cash', ?, 'primary', ?, 0)`,
  ).run(id, HLC, `${currency} wallet`, currency, opening);
}
for (const { id, account, currency, amount, note, deleted = 0 } of expenses) {
  db.prepare(
    `insert into transactions (id, created_at, updated_at, deleted, account_id, type, amount, currency, fee, note, occurred_at)
     values (?, 'x', ?, ?, ?, 'expense', ?, ?, 0, ?, '2026-09-14')`,
  ).run(id, HLC, deleted, account, amount, currency, note);
}
db.close();
