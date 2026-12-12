// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { convertAmount, rateDateFor, rateDates } from "@pernce/core";
import { inArray } from "drizzle-orm";
import { accounts, fxHistory } from "../db/schema";
import { createAccount, setAccountArchived } from "./accounts";
import { deleteAllLocalData, exportBackup } from "./backup";
import { budgetsForMonth, setBudget } from "./budgets";
import { listCategories } from "./categories";
import { PAGE_GROUPS, type DB } from "./db";
import { setupProfile } from "./profile";
import { cancelRateHistory, downloadRateHistory, refreshRateHistory } from "./rateHistory";
import { createRateSource, currenciesInUse, getRates, manualCurrencies, marketRatesMatter, rateHistory, ratesStale, setRateOverride, storeMarketRates } from "./rates";
import {
  categorySpendForRange,
  incomeExpenseForRange,
  monthToDateFor,
  monthlySeriesFor,
  netWorth,
  netWorthChange,
  netWorthTrendFor,
} from "./reports";
import { createTestDb } from "./test-utils";
import { createTransaction, deleteTransaction, listTransactions } from "./transactions";

const NOW = new Date(2026, 10, 18, 12);
const TODAY = "2026-11-18";
const round = (n: number | null | undefined) => Math.round((n ?? NaN) * 100) / 100;

async function setup({ ghs = 10_000_00 } = {}) {
  const db = await createTestDb();
  setupProfile(db, { name: "Ama", baseCurrency: "USD" });
  storeMarketRates(db, { GHS: 0.05 }, "test", "2026-11-18T06:00:00.000Z");
  const momo = createAccount(db, { name: "MoMo", type: "mobile_money", currency: "GHS", color: "primary", openingBalance: ghs });
  const food = listCategories(db).find((c) => c.name === "Groceries")!.id;
  return { db, momo, food };
}

/** Saves GHS rates for every rate date: `rate(date)`. */
function fill(db: DB, rate: (date: string) => number | null, currency = "GHS") {
  for (const date of rateDates(TODAY)) {
    const r = rate(date);
    db.insert(fxHistory).values({ date, currency, rateToUsd: r === null ? null : String(r), source: null }).run();
  }
}
/** 0.10 until October's end, then 0.05. */
const fell = (date: string) => (date <= "2026-10-31" ? 0.1 : 0.05);

const spend = (db: DB, accountId: string, occurredAt: string, amount: number, categoryId?: string) =>
  createTransaction(db, { type: "expense", accountId, occurredAt, amount, categoryId });

// ---- which rate applies ----

const source = (history: Record<string, number | null>, { market = 0.05, manual }: { market?: number; manual?: number } = {}) =>
  createRateSource({
    today: TODAY,
    market: new Map(market ? [["GHS", market]] : []),
    manual: new Map(manual ? [["GHS", manual]] : []),
    history: new Map([["GHS", new Map(Object.entries(history))]]),
  });

test("today and later use today's rate, and a manual one wins; the past ignores it", () => {
  const s = source({ "2026-11-16": 0.07 }, { manual: 0.02 });
  for (const date of [null, TODAY, "2027-01-01"]) assert.deepEqual(s.on("GHS", date), { rateToUsd: 0.02, estimated: false });
  assert.deepEqual(s.on("GHS", "2026-11-17"), { rateToUsd: 0.07, estimated: false });
  assert.equal(s.on("NGN", null), null);
  assert.equal(s.on("NGN", "2026-11-17"), null);
});

test("a date with no rate falls back up to 14 days; further, or not downloaded yet, is an estimate", () => {
  // Nov 16, 9 and 2 are Mondays; Oct 31 is a month end.
  const gap = source({ "2026-10-31": 0.1, "2026-11-02": 0.09, "2026-11-09": null, "2026-11-16": null });
  assert.deepEqual(gap.on("GHS", "2026-11-16"), { rateToUsd: 0.09, estimated: false }, "exactly 14 days");
  assert.deepEqual(gap.on("GHS", "2026-11-17"), { rateToUsd: 0.09, estimated: true }, "15 days");
  // An older rate is there, but the right one is only missing until it's downloaded.
  assert.deepEqual(source({ "2026-11-09": 0.09 }).on("GHS", "2026-11-17"), { rateToUsd: 0.09, estimated: true });
  assert.deepEqual(source({ "2026-11-02": 0.09, "2026-11-16": null }).on("GHS", "2026-11-17"), { rateToUsd: 0.09, estimated: true });
});

test("estimates: the nearest past rate, then today's market rate, then the manual one", () => {
  const s = source({ "2025-01-06": 0.08, "2026-11-16": 0.06 }, { manual: 0.02 });
  assert.deepEqual(s.on("GHS", "2025-03-01"), { rateToUsd: 0.08, estimated: true });
  assert.deepEqual(s.on("GHS", "2019-01-01"), { rateToUsd: 0.08, estimated: true }, "before the first date");
  assert.deepEqual(source({}, { manual: 0.02 }).on("GHS", "2026-11-17"), { rateToUsd: 0.05, estimated: true });
  assert.deepEqual(source({}, { market: 0, manual: 0.02 }).on("GHS", "2026-11-17"), { rateToUsd: 0.02, estimated: true });
  assert.equal(source({}, { market: 0 }).on("GHS", "2026-11-17"), null);
  // As near before as after: the earlier one.
  assert.equal(source({ "2026-01-05": 1, "2026-01-19": 2 }).on("GHS", "2026-01-12")?.rateToUsd, 1);
  assert.ok(s.on("GHS", "2026-1"), "a date being typed doesn't throw");
});

// ---- reports ----

test("GHS 10,000 held while its rate halves: $1,000, then $500", async () => {
  const { db } = await setup();
  fill(db, fell);
  const trend = netWorthTrendFor(db, 3, NOW);
  assert.deepEqual([trend.values.map(round), trend.estimated], [[1000, 1000, 500], false]);
  assert.deepEqual((({ change, pct, estimated }) => [round(change), pct, estimated])(netWorthChange(db, NOW)), [-500, -50, false]);
  const days = monthToDateFor(db, NOW).netWorth.values.map(round);
  assert.deepEqual([days.length, days[0], days[1], days.at(-1)], [18, 1000, 500, 500], "Nov 1 uses Oct 31's rate");
});

test("the past doesn't move when today's rate or a manual rate changes", async () => {
  const { db, momo, food } = await setup();
  fill(db, fell);
  spend(db, momo, "2026-10-10", 100_00, food);
  setBudget(db, { categoryId: food, period: "2026-10-01", amount: 50_00, currency: "USD" });
  const past = () => [
    netWorthTrendFor(db, 4, NOW).values.slice(0, -1).map(round),
    monthlySeriesFor(db, 4, NOW).series.map((m) => round(m.expense)),
    round(incomeExpenseForRange(db, "2026-10-01", "2026-11-01", undefined, NOW).expense),
    round(categorySpendForRange(db, "2026-10-01", "2026-11-01", NOW).entries[0].amountBase),
    round(budgetsForMonth(db, new Date(2026, 9, 1), NOW)[0].spent),
  ];
  const before = past();
  assert.deepEqual(before, [[1000, 1000, 990], [0, 0, 10, 0], 10, 10, 10]);
  storeMarketRates(db, { GHS: 0.01 }, "test", "2026-11-18T12:00:00.000Z");
  assert.deepEqual(past(), before);
  assert.equal(round(netWorth(db, NOW).totalBase), 99);
  setRateOverride(db, "GHS", 0.5);
  assert.deepEqual(past(), before);
  assert.equal(round(netWorth(db, NOW).totalBase), 4950);
  assert.deepEqual(manualCurrencies(db), ["GHS"]);
});

test("rows, categories, budgets, monthly and range totals agree", async () => {
  const { db, momo, food } = await setup();
  fill(db, (d) => 0.05 + Number(d.slice(8)) / 1000);
  for (const d of ["2026-10-01", "2026-10-05", "2026-10-05", "2026-10-19", "2026-10-31"]) spend(db, momo, d, 123_45, food);
  setBudget(db, { categoryId: food, period: "2026-10-01", amount: 500_00, currency: "USD" });
  const rates = getRates(db, NOW);
  const rows = listTransactions(db).reduce((sum, t) => sum + convertAmount(t.amount / 100, t.currency, "USD", t.occurredAt, rates)!.value, 0);
  const totals = [
    incomeExpenseForRange(db, "2026-10-01", "2026-11-01", food, NOW).expense,
    incomeExpenseForRange(db, undefined, undefined, undefined, NOW).expense,
    categorySpendForRange(db, "2026-10-01", "2026-11-01", NOW).entries[0].amountBase,
    budgetsForMonth(db, new Date(2026, 9, 1), NOW)[0].spent,
    monthlySeriesFor(db, 2, NOW).series[0].expense,
  ];
  for (const total of totals) assert.ok(Math.abs((total ?? NaN) - rows) < 1e-9, `${total} is ${rows}`);
});

test("net worth history includes what transfers and fees cost, and leaves out archived accounts and the future", async () => {
  const { db, momo } = await setup();
  fill(db, () => 0.05);
  const usd = createAccount(db, { name: "Bank", type: "bank", currency: "USD", color: "primary", openingBalance: 100_00 });
  const old = createAccount(db, { name: "Old", type: "bank", currency: "USD", color: "primary", openingBalance: 7_000_00 });
  setAccountArchived(db, old, true);
  // $40 and a $2 fee for GHS 600, worth $30.
  createTransaction(db, { type: "transfer", accountId: usd, transferAccountId: momo, amount: 40_00, transferAmount: 600_00, fee: 2_00, occurredAt: "2026-11-10" });
  spend(db, usd, "2026-11-25", 5_00);

  const trend = netWorthTrendFor(db, 2, NOW);
  assert.deepEqual(trend.values.map(round), [600, 583]);
  assert.equal(trend.values.at(-1), netWorth(db, NOW).totalBase, "the last point is the headline");
  assert.equal(round(netWorthChange(db, NOW).change), -17);
  const mtd = monthToDateFor(db, NOW);
  assert.deepEqual([round(mtd.netWorth.values[8]), round(mtd.netWorth.values[9]), round(mtd.netWorth.values.at(-1))], [600, 588, 588]);
  assert.equal(mtd.hasFuture, true);
  assert.equal(mtd.points.at(-1)!.expense, 2);
});

test("no percentage when last month ended at zero or less; estimates are flagged", async () => {
  const { db } = await setup({ ghs: 0 });
  assert.deepEqual(netWorthChange(db, NOW), { change: 0, pct: null, missing: [], estimated: false }, "zero needs no rate");
  const b = await setup({ ghs: -100_00 });
  const change = netWorthChange(b.db, NOW);
  assert.deepEqual([change.pct, change.estimated], [null, true]);
  assert.equal(netWorthTrendFor(b.db, 2, NOW).estimated, true);
  assert.equal(netWorthTrendFor(b.db, 1, NOW).estimated, false, "only now");
});

test("January compares with last year's end", async () => {
  const { db } = await setup();
  fill(db, (d) => (d <= "2025-12-31" ? 0.2 : 0.05));
  assert.equal(round(netWorthChange(db, new Date(2026, 0, 5)).change), -1500);
});

test("grouped reads longer than one page lose nothing", async () => {
  const { db, momo } = await setup();
  db.transaction((tx) => {
    for (let i = 0; i < PAGE_GROUPS + 50; i++) {
      const d = new Date(Date.UTC(2022, 0, 1 + i)).toISOString().slice(0, 10);
      spend(tx, momo, d, 100);
    }
  });
  assert.equal(round(incomeExpenseForRange(db, undefined, undefined, undefined, NOW).expense), round((PAGE_GROUPS + 50) * 0.05));
});

test("past balances read over more than one page lose nothing", async () => {
  const { db, momo } = await setup();
  fill(db, () => 0.05);
  const cash = createAccount(db, { name: "Cash", type: "cash", currency: "GHS", color: "primary", openingBalance: 0 });
  // Two groups a day (one per account), every day back from last month.
  const days = PAGE_GROUPS + 50;
  db.transaction((tx) => {
    for (let i = 1; i <= days; i++) {
      const d = new Date(Date.UTC(2026, 9, 31 - i)).toISOString().slice(0, 10);
      spend(tx, momo, d, 1_00);
      spend(tx, cash, d, 1_00);
    }
    // This month's, which the end of last month mustn't include.
    spend(tx, momo, "2026-11-10", 50_00);
  });
  const [lastMonth, today] = netWorthTrendFor(db, 2, NOW).values;
  // Opening GHS 10,000, less two a day before the end of October, at $0.05.
  assert.equal(round(lastMonth), round((10_000 - 2 * days) * 0.05));
  assert.equal(round(today), round((10_000 - 2 * days - 50) * 0.05));
});

// ---- download ----

type Reply = { status?: number; body?: unknown; fail?: boolean };

/** A fake host. Records the date of every request. */
function host(reply: (date: string, mirror: boolean) => Reply) {
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    const date = /\d{4}-\d{2}-\d{2}/.exec(url)![0];
    asked.push(date);
    const { status = 200, body, fail } = reply(date, url.includes("pages.dev"));
    if (fail) throw new TypeError("Network request failed");
    return { ok: status === 200, status, json: async () => body };
  }) as unknown as typeof fetch;
  return { asked, fetchImpl };
}
const file = (date: string) => ({ body: { date, usd: { ghs: 1 / fell(date), ngn: 1000, eur: 0.5 } } });
const all = rateDates(TODAY);

test("everyone asks for the same dates, newest first, whatever their transactions", async () => {
  const asked: string[][] = [];
  for (const dates of [[], ["2024-07-04", "2026-11-17"], ["2019-02-03"]]) {
    const { db, momo } = await setup();
    for (const d of dates) spend(db, momo, d, 100);
    const h = host(file);
    await downloadRateHistory(db, { fetchImpl: h.fetchImpl, now: NOW });
    asked.push(h.asked);
  }
  assert.deepEqual(asked[0], all);
  assert.deepEqual(asked[1], all);
  assert.deepEqual(asked[2], all);
});

test("it saves only the currencies in use, then asks for nothing more; two devices end up the same", async () => {
  const a = await setup();
  const b = await setup();
  const first = host(file);
  assert.equal((await downloadRateHistory(a.db, { fetchImpl: first.fetchImpl, now: NOW })).saved, all.length);
  assert.deepEqual([...rateHistory(a.db).keys()], ["GHS"]);
  const again = host(file);
  await downloadRateHistory(a.db, { fetchImpl: again.fetchImpl, now: NOW });
  assert.deepEqual(again.asked, []);
  // The other one's primary host is down throughout.
  await downloadRateHistory(b.db, { fetchImpl: host((d, mirror) => (mirror ? file(d) : { status: 503 })).fetchImpl, now: NOW });
  assert.deepEqual(rateHistory(b.db), rateHistory(a.db));
  assert.ok(!JSON.stringify(exportBackup(a.db)).includes("fx_history") && !("fxHistory" in exportBackup(a.db)));
});

test("nothing is downloaded with one currency; a new one fills in its own past", async () => {
  const db = await createTestDb();
  setupProfile(db, { name: "Ama", baseCurrency: "GHS" });
  createAccount(db, { name: "Cash", type: "cash", currency: "GHS", color: "primary", openingBalance: 1 });
  const h = host(file);
  await downloadRateHistory(db, { fetchImpl: h.fetchImpl, now: NOW });
  assert.deepEqual([currenciesInUse(db), h.asked], [["GHS"], []]);

  createAccount(db, { name: "Naira", type: "cash", currency: "NGN", color: "primary", openingBalance: 1 });
  await downloadRateHistory(db, { fetchImpl: h.fetchImpl, now: NOW });
  assert.deepEqual(h.asked, all);
  createAccount(db, { name: "Euro", type: "cash", currency: "EUR", color: "primary", openingBalance: 1 });
  await downloadRateHistory(db, { fetchImpl: h.fetchImpl, now: NOW });
  assert.equal(h.asked.length, 2 * all.length);
  for (const c of ["GHS", "NGN", "EUR"]) assert.equal(rateHistory(db).get(c)?.size, all.length, c);
});

test("a file without a currency means it has none; neither a bad file nor an error does", async () => {
  const { db } = await setup();
  const [newest, second, third, fourth] = all;
  const h = host((d) =>
    d === newest
      ? { body: { date: d, usd: { eur: 1 } } }
      : d === second
        ? { body: { date: "2020-01-01", usd: { ghs: 10 } } }
        : d === third
          ? { status: 500 }
          : d === fourth
            ? { body: "<html>" }
            : file(d),
  );
  await downloadRateHistory(db, { fetchImpl: h.fetchImpl, now: NOW });
  const ghs = rateHistory(db).get("GHS")!;
  assert.equal(ghs.get(newest), null);
  // Three failures in a row stop it, after both hosts were tried for each.
  for (const d of [second, third, fourth]) assert.equal(ghs.has(d), false, d);
  assert.equal(h.asked.length, 1 + 3 * 2);

  await downloadRateHistory(db, { fetchImpl: host(file).fetchImpl, now: NOW });
  assert.equal(rateHistory(db).get("GHS")!.size, all.length, "the next run gets them");
});

test("a date missing from both hosts counts as having no rate only after a week", async () => {
  const { db } = await setup();
  const recent = all[0];
  const older = all.find((d) => d <= "2026-11-11")!;
  const mixed = all.find((d) => d < older)!;
  assert.ok(recent > "2026-11-11");
  const h = host((d, mirror) =>
    d === recent || d === older ? { status: 404 } : d === mixed ? (mirror ? { fail: true } : { status: 404 }) : file(d),
  );
  await downloadRateHistory(db, { fetchImpl: h.fetchImpl, now: NOW });
  const ghs = rateHistory(db).get("GHS")!;
  assert.equal(ghs.has(recent), false);
  assert.equal(ghs.get(older), null);
  assert.equal(ghs.has(mixed), false, "one host couldn't be asked");
  assert.equal(ghs.size, all.length - 2);
});

test("offline stops after three dates, and an interrupted download carries on", async () => {
  const { db } = await setup();
  const offline = host(() => ({ fail: true }));
  assert.equal((await downloadRateHistory(db, { fetchImpl: offline.fetchImpl, now: NOW })).saved, 0);
  assert.equal(offline.asked.length, 6);

  let n = 0;
  const drops = host((d) => (n++ < 10 ? file(d) : { fail: true }));
  assert.equal((await downloadRateHistory(db, { fetchImpl: drops.fetchImpl, now: NOW })).saved, 10);
  const rest = host(file);
  await downloadRateHistory(db, { fetchImpl: rest.fetchImpl, now: NOW });
  assert.deepEqual(rest.asked, all.slice(10));
});

test("deleting local data clears past rates, and a reply on its way isn't saved", async () => {
  const { db } = await setup();
  let n = 0;
  const h = host((d) => {
    if (++n === 5) deleteAllLocalData(db);
    return file(d);
  });
  await downloadRateHistory(db, { fetchImpl: h.fetchImpl, now: NOW });
  assert.equal(h.asked.length, 5);
  assert.equal(db.select().from(fxHistory).all().length, 0);
});

test("asked again during a run, it goes round once more", async () => {
  const { db } = await setup();
  let n = 0;
  const h = host((d) => {
    if (++n === 3) {
      createAccount(db, { name: "Naira", type: "cash", currency: "NGN", color: "primary", openingBalance: 1 });
      void refreshRateHistory(db, h.fetchImpl);
    }
    return file(d);
  });
  await refreshRateHistory(db, h.fetchImpl);
  assert.ok(rateHistory(db).get("NGN")!.size > 0);
  assert.equal(rateHistory(db).get("NGN")!.size, rateHistory(db).get("GHS")!.size);
  cancelRateHistory();
});

test("a run for one database doesn't stand in for another's", async () => {
  const a = await setup();
  const b = await setup();
  const h = host(file);
  await Promise.all([refreshRateHistory(a.db, h.fetchImpl), refreshRateHistory(b.db, h.fetchImpl)]);
  assert.ok(rateHistory(a.db).get("GHS")!.size > 0);
  assert.equal(rateHistory(b.db).get("GHS")!.size, rateHistory(a.db).get("GHS")!.size);
});

test("saved rates are used at once, not from a stale cache", async () => {
  const { db } = await setup();
  assert.equal(getRates(db, NOW).on("GHS", "2026-11-17")?.estimated, true);
  fill(db, fell);
  assert.deepEqual(getRates(db, NOW).on("GHS", "2026-11-17"), { rateToUsd: 0.05, estimated: false });
  // Tomorrow, today is in the past.
  assert.equal(getRates(db, new Date(2026, 10, 19)).on("GHS", TODAY)?.rateToUsd, 0.05);
  assert.equal(rateDateFor(TODAY), "2026-11-16");
});

test("currencies in use come from the accounts that live rows touch", async () => {
  const { db, momo, food } = await setup();
  const eur = createAccount(db, { name: "Revolut", type: "bank", currency: "EUR", color: "primary", openingBalance: 0 });
  const jpy = createAccount(db, { name: "Suica", type: "cash", currency: "JPY", color: "primary", openingBalance: 0 });
  const usd = createAccount(db, { name: "Chase", type: "bank", currency: "USD", color: "primary", openingBalance: 0 });
  createTransaction(db, { type: "expense", accountId: eur, categoryId: food, amount: 5_00, occurredAt: TODAY });
  createTransaction(db, { type: "transfer", accountId: usd, transferAccountId: momo, amount: 10_00, transferAmount: 150_00, occurredAt: TODAY });
  const gone = createTransaction(db, { type: "expense", accountId: jpy, categoryId: food, amount: 500_00, occurredAt: TODAY });
  assert.deepEqual(currenciesInUse(db), ["EUR", "GHS", "JPY", "USD"]);

  // Accounts only go by sync. One whose transactions are still live counts;
  // one whose transactions are gone too doesn't.
  deleteTransaction(db, gone);
  db.update(accounts).set({ deleted: true }).where(inArray(accounts.id, [eur, jpy, momo])).run();
  assert.deepEqual(currenciesInUse(db), ["EUR", "GHS", "USD"]);
});

test("ratesStale: none, from an earlier day, or over 12 hours old", () => {
  const at = (h: number, m = 0, day = 18) => new Date(2026, 10, day, h, m).toISOString();
  assert.equal(ratesStale(null, NOW), true);
  assert.equal(ratesStale("not a date", NOW), true);
  assert.equal(ratesStale(at(9), NOW), false); // this morning
  assert.equal(ratesStale(at(23, 30, 17), new Date(2026, 10, 18, 0, 30)), true); // an hour ago, but yesterday
  assert.equal(ratesStale(at(0, 5), new Date(2026, 10, 18, 12, 5)), true); // 12 hours, same day
  assert.equal(ratesStale(at(0, 5), new Date(2026, 10, 18, 12, 4)), false);
});

test("marketRatesMatter: only when something converts at a market rate", async () => {
  const db = await createTestDb();
  assert.equal(marketRatesMatter(db, ["GHS", "GHS"], "GHS"), false); // all in base
  assert.equal(marketRatesMatter(db, ["GHS", "EUR"], "GHS"), true);
  assert.equal(marketRatesMatter(db, ["USD"], "GHS"), true); // USD -> GHS needs GHS's rate
  setRateOverride(db, "GHS", 0.08);
  assert.equal(marketRatesMatter(db, ["USD"], "GHS"), false);
  assert.equal(marketRatesMatter(db, ["GHS", "EUR"], "GHS"), true);
  setRateOverride(db, "EUR", 1.1);
  assert.equal(marketRatesMatter(db, ["GHS", "EUR"], "GHS"), false); // all manual
});
