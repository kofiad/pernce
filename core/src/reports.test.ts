// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { convertAmount, fixedRates, type RateSource } from "./currency";
import { Flows, budgetProgress, categorySpend, mergeMissing, monthlySeries, summarizeNetWorth } from "./reports";

const rates = fixedRates({ GHS: 0.08, XOF: 0.0016 });
const none = fixedRates({});
const date = "2026-09-01";

test("reports: net worth, budgets, category spend", () => {
  const nw = summarizeNetWorth(
    [
      { currency: "USD", balance: 100 },
      { currency: "GHS", balance: 1000 },
    ],
    "USD",
    rates,
    null,
  );
  assert.equal(nw.totalBase, 180);

  const spend = [
    { date, categoryId: "food", currency: "USD", total: 30 },
    { date, categoryId: "food", currency: "GHS", total: 250 },
    { date: "2026-09-02", categoryId: "food", currency: "GHS", total: 0 },
    { date, categoryId: "rent", currency: "USD", total: 500 },
  ];
  const b = budgetProgress({ categoryId: "food", amount: 40, currency: "USD" }, spend, rates);
  assert.equal(b.spent, 50);
  assert.deepEqual(b.convertedFrom, ["GHS"]);
  assert.equal(b.over, true);

  const cs = categorySpend(spend, [{ id: "food" }, { id: "rent" }], "USD", rates);
  assert.deepEqual(
    cs.entries.map((c) => c.category?.id),
    ["rent", "food"],
  );
});

test("reports: monthly series counts transfer fees as spend and fills empty months", () => {
  const now = new Date(2026, 8, 15);
  const { series, missing } = monthlySeries(
    [
      { date: "2026-09-02", type: "income", currency: "USD", total: 100, fees: 0 },
      { date: "2026-09-30", type: "transfer", currency: "USD", total: 50, fees: 2 },
      { date: "2026-07-01", type: "expense", currency: "GHS", total: 125, fees: 0 },
    ],
    3,
    "USD",
    rates,
    now,
  );
  assert.deepEqual(
    series.map((s) => [s.month.getMonth(), s.income, s.expense]),
    [
      [6, 0, 10],
      [7, 0, 0],
      [8, 100, 2],
    ],
  );
  assert.deepEqual(missing, []);
});

test("missing rates: nothing is ever valued 1:1 with USD", () => {
  assert.equal(convertAmount(1_000_000, "NGN", "USD", null, none), null);
  assert.equal(convertAmount(5, "USD", "NGN", null, none), null, "base");
  assert.equal(convertAmount(5, "NGN", "GHS", null, none), null, "both");
  for (const bad of [0, -1, NaN, Infinity]) {
    assert.equal(convertAmount(5, "NGN", "USD", null, fixedRates({ NGN: bad })), null, String(bad));
  }
  // These need no rate.
  assert.deepEqual(convertAmount(5, "NGN", "NGN", null, none), { value: 5, estimated: false });
  assert.deepEqual(convertAmount(0, "NGN", "GHS", null, none), { value: 0, estimated: false });
  assert.deepEqual(convertAmount(100, "GHS", "USD", null, rates), { value: 8, estimated: false }, "USD is always 1");
});

test("missing rates: net worth leaves them out, names them once, and is null when nothing converts", () => {
  const mixed = summarizeNetWorth(
    [
      { currency: "USD", balance: 100 },
      { currency: "NGN", balance: 1_000_000 },
      { currency: "NGN", balance: 5 },
      { currency: "KES", balance: 1 },
      { currency: "VND", balance: 0 },
    ],
    "USD",
    rates,
    null,
  );
  assert.equal(mixed.totalBase, 100);
  assert.deepEqual(mixed.missing, ["KES", "NGN"]);
  assert.deepEqual(mixed.byCurrency.find((b) => b.currency === "NGN"), { currency: "NGN", amount: 1_000_005, amountBase: null });

  const unknown = summarizeNetWorth([{ currency: "USD", balance: 100 }, { currency: "GHS", balance: 1 }], "NGN", rates, null);
  assert.equal(unknown.totalBase, null);
  assert.deepEqual(unknown.missing, ["GHS", "USD"]);
  const own = summarizeNetWorth([{ currency: "USD", balance: 100 }, { currency: "NGN", balance: 7 }], "NGN", rates, null);
  assert.equal(own.totalBase, 7, "the base currency's own amounts need no rate");
  // An empty account in the base currency doesn't make an unknown total zero.
  assert.equal(summarizeNetWorth([{ currency: "USD", balance: 0 }, { currency: "NGN", balance: 7 }], "USD", rates, null).totalBase, null);
  assert.equal(summarizeNetWorth([], "NGN", none, null).totalBase, 0, "no accounts is zero");
  assert.equal(summarizeNetWorth([{ currency: "USD", balance: 5 }, { currency: "USD", balance: -5 }, { currency: "NGN", balance: 1 }], "USD", rates, null).totalBase, 0);
});

test("missing rates: a budget's spending is a minimum, and only 'over' can be told", () => {
  const spend = [
    { date, categoryId: "food", currency: "USD", total: 30 },
    { date, categoryId: "food", currency: "NGN", total: 9000 },
    { date, categoryId: "rent", currency: "KES", total: 1 },
  ];
  const under = budgetProgress({ categoryId: "food", amount: 500, currency: "USD" }, spend, rates);
  assert.deepEqual([under.spent, under.over, under.missing, under.convertedFrom], [30, false, ["NGN"], []]);
  const over = budgetProgress({ categoryId: "food", amount: 20, currency: "USD" }, spend, rates);
  assert.deepEqual([over.over, over.remaining, over.missing], [true, -10, ["NGN"]]);
});

test("missing rates: category, monthly and in/out totals say what they leave out", () => {
  const cs = categorySpend(
    [
      { date, categoryId: "food", currency: "USD", total: 30 },
      { date, categoryId: "food", currency: "NGN", total: 9000 },
      { date, categoryId: "rent", currency: "NGN", total: 1 },
    ],
    [{ id: "food" }, { id: "rent" }],
    "USD",
    rates,
  );
  assert.deepEqual([cs.entries.map((e) => [e.category?.id, e.amountBase]), cs.missing], [[["food", 30]], ["NGN"]]);

  const month = (m: string, currency: string, type: "income" | "transfer", fees = 0) => ({ date: `${m}-15`, type, currency, total: 10, fees });
  const ms = monthlySeries(
    [month("2026-09", "USD", "income"), month("2026-09", "NGN", "transfer", 4), month("2026-08", "VND", "transfer"), month("2025-01", "KES", "income")],
    2,
    "USD",
    rates,
    new Date(2026, 8, 15),
  );
  assert.deepEqual(ms.series.map((s) => [s.income, s.expense]), [[0, 0], [10, 0]]);
  assert.deepEqual(ms.missing, ["NGN"], "not a transfer without a fee, nor a month outside the range");

  const flows = new Flows("USD", rates);
  flows.add({ date, type: "income", currency: "NGN", total: 10, fees: 0 });
  assert.deepEqual([flows.income.total(), flows.expense.total()], [
    { value: null, missing: ["NGN"], estimated: false },
    { value: 0, missing: [], estimated: false },
  ]);
  assert.deepEqual(mergeMissing(["NGN", "KES"], [], ["KES"]), ["KES", "NGN"]);
});

/** GHS was worth 0.1 USD until September, then 0.05. From August the rate is an estimate. */
const falling: RateSource = {
  on: (currency, d) =>
    currency === "GHS" ? { rateToUsd: d !== null && d < "2026-09-01" ? 0.1 : 0.05, estimated: d !== null && d.startsWith("2026-08") } : null,
};

test("each amount is converted at its own day's rates before it's added up", () => {
  const spend = (d: string) => ({ date: d, categoryId: "food", currency: "GHS", total: 100 });
  const rows = [spend("2026-07-31"), spend("2026-09-01")];
  assert.equal(budgetProgress({ categoryId: "food", amount: 100, currency: "USD" }, rows, falling).spent, 15);
  assert.deepEqual(budgetProgress({ categoryId: "food", amount: 100, currency: "USD" }, rows, falling).convertedFrom, ["GHS"], "named once");
  assert.equal(categorySpend(rows, [{ id: "food" }], "USD", falling).entries[0].amountBase, 15);

  const flow = (d: string) => ({ date: d, type: "expense" as const, currency: "GHS", total: 100, fees: 0 });
  const ms = monthlySeries([flow("2026-07-31"), flow("2026-09-01")], 3, "USD", falling, new Date(2026, 8, 15));
  assert.deepEqual([ms.series.map((m) => m.expense), ms.estimated], [[10, 0, 5], false]);
  assert.equal(monthlySeries([flow("2026-08-02")], 3, "USD", falling, new Date(2026, 8, 15)).estimated, true);
  assert.equal(monthlySeries([flow("2026-08-02")], 1, "USD", falling, new Date(2026, 8, 15)).estimated, false, "outside the range");

  const worth = (d: string | null) => summarizeNetWorth([{ currency: "GHS", balance: 10_000 }], "USD", falling, d);
  assert.deepEqual([worth("2026-07-31").totalBase, worth(null).totalBase], [1000, 500]);
  assert.deepEqual([worth("2026-08-31").estimated, worth(null).estimated], [true, false]);
  // An estimate on either side makes the result one; not if nothing was converted.
  assert.equal(convertAmount(5, "USD", "GHS", "2026-08-02", falling)?.estimated, true);
  assert.equal(convertAmount(0, "USD", "GHS", "2026-08-02", falling)?.estimated, false);
});
