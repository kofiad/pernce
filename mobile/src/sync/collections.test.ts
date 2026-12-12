// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { webcrypto } from "node:crypto";
import { CURRENCIES } from "@pernce/core";
import { listCategories } from "../data/categories";
import type { DB } from "../data/db";
import { setupProfile } from "../data/profile";
import { createTestDb } from "../data/test-utils";
import { COLLECTION_BY_NAME, toPayload } from "./collections";
import { formatRecoveryKey, parseRecoveryKey } from "./recoveryKey";

/** What travels in a record's payload (collections.ts): money in every
 * currency, older builds' formats, and the recovery key's text form. */

const catId = (db: DB, name: string) => listCategories(db).find((c) => c.name === name)!.id;

test("recovery keys round-trip and forgive look-alike characters", () => {
  const key = webcrypto.getRandomValues(new Uint8Array(32));
  const text = formatRecoveryKey(key);
  assert.match(text, /^([0-9A-HJKMNP-TV-Z]{4}-){12}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.deepEqual(parseRecoveryKey(text), key);
  assert.deepEqual(parseRecoveryKey(` ${text.toLowerCase().replace(/-/g, " ")} `), key);
  assert.deepEqual(parseRecoveryKey(text.replace(/0/g, "O").replace(/1/g, "l")), key);
  assert.equal(parseRecoveryKey(text.slice(5)), null);
  assert.equal(parseRecoveryKey(text.replace(/^./, "U")), null);
});

test("payloads from builds before CFA centimes are read as whole francs", async () => {
  const db = await createTestDb();
  setupProfile(db, { baseCurrency: "USD" });
  const account = COLLECTION_BY_NAME.get("account")!;
  const raw = { createdAt: "2026-09-01T00:00:00.000Z", name: "Wave", type: "mobile_money", institution: null, color: "primary", icon: null, archived: false };
  assert.equal(account.parse(db, { ...raw, currency: "XOF", openingBalance: 5000 }).openingBalance, 5000_00);
  assert.equal(account.parse(db, { ...raw, currency: "XAF", openingBalance: 5000 }).openingBalance, 5000_00);
  assert.equal(account.parse(db, { ...raw, currency: "USD", openingBalance: 5000 }).openingBalance, 5000);
  // What this build pushes says so, and reads back unchanged.
  const pushed = toPayload({ id: "a", updatedAt: "x", deleted: false, ...raw, currency: "XOF", openingBalance: 5000_00 });
  assert.equal(pushed.cfaCentimes, true);
  assert.equal(account.parse(db, pushed).openingBalance, 5000_00);

  const budget = COLLECTION_BY_NAME.get("budget")!;
  const b = { createdAt: "2026-09-01T00:00:00.000Z", categoryId: catId(db, "Groceries"), period: "2026-09-01", currency: "XAF", color: null, icon: null };
  assert.equal(budget.parse(db, { ...b, amount: 200 }).amount, 200_00);
  assert.equal(budget.parse(db, { ...b, amount: 200_00, cfaCentimes: true }).amount, 200_00);
});

const PAYLOAD = { createdAt: "2026-09-01T00:00:00.000Z" };
const accountIn = (currency: string, openingBalance: unknown) => ({
  ...PAYLOAD,
  name: currency,
  type: "cash",
  institution: null,
  currency,
  color: "primary",
  icon: null,
  openingBalance,
  archived: false,
  cfaCentimes: true,
});

test("a row in a 3-decimal currency travels as exact text, which older builds refuse", async () => {
  const row = { id: "t", updatedAt: "x", deleted: false, type: "transfer", transferAmount: null as number | null, transferCurrency: null as string | null };
  const send = (over: object) => toPayload({ ...row, currency: "USD", amount: 10_55, fee: 5, ...over });

  // Every amount in the row, not only the one in dinars.
  const toDinar = send({ transferAmount: 1_005, transferCurrency: "KWD" });
  assert.deepEqual([toDinar.amount, toDinar.fee, toDinar.transferAmount], ["10.55", "0.05", "1.005"]);
  const fromDinar = send({ currency: "KWD", amount: 1_234, fee: 0, transferAmount: 1500_55, transferCurrency: "JPY" });
  assert.deepEqual([fromDinar.amount, fromDinar.fee, fromDinar.transferAmount], ["1.234", "0.000", "1500.55"]);
  assert.equal(toPayload({ currency: "BHD", openingBalance: -5 }).openingBalance, "-0.005");
  assert.equal(send({ currency: "KWD", amount: 5, fee: 0 }).transferAmount, null);
  // Older builds take whole numbers only (Number.isSafeInteger).
  for (const v of [toDinar.amount, toDinar.fee, toDinar.transferAmount]) assert.equal(Number.isSafeInteger(v), false);
  // The rest is as it was: yen (still stored in hundredths) and CFA francs included.
  for (const [currency, other] of [["USD", "GHS"], ["XOF", "XAF"], ["JPY", "USD"], ["USD", "KRW"]]) {
    const p = send({ currency, transferAmount: 5, transferCurrency: other });
    assert.deepEqual([p.amount, p.fee, p.transferAmount], [10_55, 5, 5], `${currency} ${other}`);
  }
});

test("whatever this build pushes reads back unchanged, in every currency", async () => {
  // A number in a 3-decimal currency is read as an older build's hundredths
  // and multiplied by 10, so toPayload must never send one (collections.ts).
  const db = await createTestDb();
  setupProfile(db, { baseCurrency: "USD" });
  const account = COLLECTION_BY_NAME.get("account")!;
  const { cfaCentimes: _c, openingBalance: _o, ...raw } = accountIn("USD", 0);
  for (const { code } of CURRENCIES) {
    for (const openingBalance of [0, 1, -1_005, 123_456_789]) {
      const pushed = toPayload({ id: "a", updatedAt: "x", deleted: false, ...raw, currency: code, openingBalance });
      assert.equal(account.parse(db, pushed).openingBalance, openingBalance, `${code} ${openingBalance}`);
    }
  }
});

test("older records are converted as they're read, without rounding; text is read exactly and strictly", async () => {
  const db = await createTestDb();
  setupProfile(db, { baseCurrency: "USD" });
  const opening = (currency: string, value: unknown, cfaCentimes = true) =>
    COLLECTION_BY_NAME.get("account")!.parse(db, { ...accountIn(currency, value), cfaCentimes }).openingBalance;
  assert.equal(opening("JPY", -10_50), -10_50, "yen keep their cents");
  assert.equal(opening("KWD", 1_23), 1_230);
  assert.equal(opening("KWD", 1_23, false), 1_230);
  assert.equal(opening("XOF", 1500, false), 1500_00);
  assert.equal(opening("KWD", "1.234"), 1_234);
  assert.equal(opening("KWD", "-1.2"), -1_200);
  for (const bad of ["1.2345", "1e3", "", " 1", "9007199254740.993", 1.5, 2 ** 53, null, true]) {
    assert.throws(() => opening("KWD", bad), /./, String(bad));
  }
  assert.throws(() => opening("KWD", 900719925474100), /too large/);

  const budget = (amount: unknown) =>
    COLLECTION_BY_NAME.get("budget")!.parse(db, { ...PAYLOAD, categoryId: "c", period: "2026-09-01", currency: "JPY", color: null, icon: null, amount, cfaCentimes: true }).amount;
  assert.equal(budget(20), 20, "¥0.20 stays ¥0.20");
  assert.throws(() => budget(0), /positive/);
  assert.throws(() => budget(-20), /positive/);
});

