import assert from "node:assert/strict";
import { test } from "node:test";
import { toBaseCurrency } from "./currency";
import { Flows, budgetProgress, categorySpend, mergeMissing, monthlySeries, netWorthTrend, summarizeNetWorth } from "./reports";

const rates = { USD: 1, GHS: 0.08, XOF: 0.0016 };

test("reports: net worth, budgets, category spend", () => {
  const nw = summarizeNetWorth(
    [
      { currency: "USD", balance: 100 },
      { currency: "GHS", balance: 1000 },
    ],
    "USD",
    rates,
  );
  assert.equal(nw.totalBase, 180);

  const spend = [
    { categoryId: "food", currency: "USD", total: 30 },
    { categoryId: "food", currency: "GHS", total: 250 },
    { categoryId: "rent", currency: "USD", total: 500 },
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
      { month: "2026-09", type: "income", currency: "USD", total: 100, fees: 0 },
      { month: "2026-09", type: "transfer", currency: "USD", total: 50, fees: 2 },
      { month: "2026-07", type: "expense", currency: "GHS", total: 125, fees: 0 },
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
  assert.deepEqual(
    netWorthTrend(series, 500).map((p) => p.value),
    [402, 402, 500],
  );
  assert.deepEqual(missing, []);
});

test("missing rates: nothing is ever valued 1:1 with USD", () => {
  assert.equal(toBaseCurrency(1_000_000, "NGN", "USD", { USD: 1 }), null);
  assert.equal(toBaseCurrency(5, "USD", "NGN", { USD: 1 }), null, "base");
  assert.equal(toBaseCurrency(5, "NGN", "GHS", {}), null, "both");
  for (const bad of [0, -1, NaN, Infinity]) assert.equal(toBaseCurrency(5, "NGN", "USD", { NGN: bad }), null, String(bad));
  // These need no rate.
  assert.equal(toBaseCurrency(5, "NGN", "NGN", {}), 5);
  assert.equal(toBaseCurrency(0, "NGN", "GHS", {}), 0);
  assert.equal(toBaseCurrency(100, "GHS", "USD", { GHS: 0.08 }), 8, "USD is always 1");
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
  );
  assert.equal(mixed.totalBase, 100);
  assert.deepEqual(mixed.missing, ["KES", "NGN"]);
  assert.deepEqual(mixed.byCurrency.find((b) => b.currency === "NGN"), { currency: "NGN", amount: 1_000_005, amountBase: null });

  const none = summarizeNetWorth([{ currency: "USD", balance: 100 }, { currency: "GHS", balance: 1 }], "NGN", rates);
  assert.equal(none.totalBase, null);
  assert.deepEqual(none.missing, ["GHS", "USD"]);
  const own = summarizeNetWorth([{ currency: "USD", balance: 100 }, { currency: "NGN", balance: 7 }], "NGN", rates);
  assert.equal(own.totalBase, 7, "the base currency's own amounts need no rate");
  // An empty account in the base currency doesn't make an unknown total zero.
  assert.equal(summarizeNetWorth([{ currency: "USD", balance: 0 }, { currency: "NGN", balance: 7 }], "USD", rates).totalBase, null);
  assert.equal(summarizeNetWorth([], "NGN", {}).totalBase, 0, "no accounts is zero");
  assert.equal(summarizeNetWorth([{ currency: "USD", balance: 5 }, { currency: "USD", balance: -5 }, { currency: "NGN", balance: 1 }], "USD", rates).totalBase, 0);
});

test("missing rates: a budget's spending is a minimum, and only 'over' can be told", () => {
  const spend = [
    { categoryId: "food", currency: "USD", total: 30 },
    { categoryId: "food", currency: "NGN", total: 9000 },
    { categoryId: "rent", currency: "KES", total: 1 },
  ];
  const under = budgetProgress({ categoryId: "food", amount: 500, currency: "USD" }, spend, rates);
  assert.deepEqual([under.spent, under.over, under.missing, under.convertedFrom], [30, false, ["NGN"], []]);
  const over = budgetProgress({ categoryId: "food", amount: 20, currency: "USD" }, spend, rates);
  assert.deepEqual([over.over, over.remaining, over.missing], [true, -10, ["NGN"]]);
});

test("missing rates: category, monthly and in/out totals say what they leave out", () => {
  const cs = categorySpend(
    [
      { categoryId: "food", currency: "USD", total: 30 },
      { categoryId: "food", currency: "NGN", total: 9000 },
      { categoryId: "rent", currency: "NGN", total: 1 },
    ],
    [{ id: "food" }, { id: "rent" }],
    "USD",
    rates,
  );
  assert.deepEqual([cs.entries.map((e) => [e.category?.id, e.amountBase]), cs.missing], [[["food", 30]], ["NGN"]]);

  const month = (m: string, currency: string, type: "income" | "transfer", fees = 0) => ({ month: m, type, currency, total: 10, fees });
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
  flows.add({ type: "income", currency: "NGN", total: 10, fees: 0 });
  assert.deepEqual([flows.income.total(), flows.expense.total()], [{ value: null, missing: ["NGN"] }, { value: 0, missing: [] }]);
  assert.deepEqual(mergeMissing(["NGN", "KES"], [], ["KES"]), ["KES", "NGN"]);
});
