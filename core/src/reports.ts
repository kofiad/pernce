// SPDX-License-Identifier: AGPL-3.0-only
import { convertAmount, type RateSource } from "./currency";
import type { TransactionType } from "./transactions";

/** Pure aggregations behind the dashboard, budgets and analytics. Each
 * app does its own grouped query (SQLite on both)
 * and hands the rows here, so the arithmetic - FX conversion, what counts
 * as spend - is the same everywhere. Amounts in rows are plain numbers in
 * major units. Rows that happened on a day carry its date, and are
 * converted at that day's rates before they're added up. */

export function monthStart(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

/** First day of the *next* month - an exclusive upper bound. */
export function monthEnd(d: Date) {
  return new Date(d.getFullYear(), d.getMonth() + 1, 1);
}

/** "YYYY-MM" for the month `d` falls in, in local time. */
export function monthKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** A sum in one currency. Amounts with no exchange rate are left out, and
 * `missing` names their currencies (sorted, once each), so the UI can say
 * so. `estimated`: at least one was converted at an estimated rate. `value` is null when there was something to add up but none of it
 * could be converted: the total isn't zero, it's unknown. */
export type Total = { value: number | null; missing: string[]; estimated: boolean };

/** Builds a Total. Zero amounts need no rate, so they're never missing. */
export class Sum {
  private known = 0;
  private converted = false;
  private readonly left = new Set<string>();
  /** Whether anything was converted at an estimated rate. */
  estimated = false;

  constructor(
    private readonly currency: string,
    private readonly rates: RateSource,
  ) {}

  /** Adds an amount at `date`'s rates (null: now's). Returns what it came
   * to, or null if it was left out. */
  add(amount: number, currency: string, date: string | null): number | null {
    const result = convertAmount(amount, currency, this.currency, date, this.rates);
    if (result === null) {
      this.left.add(currency);
      return null;
    }
    this.known += result.value;
    if (amount !== 0) this.converted = true;
    if (result.estimated) this.estimated = true;
    return result.value;
  }

  /** What could be converted: 0 if nothing could. Only for where the
   * missing part is shown as well; otherwise use total(). */
  get partial(): number {
    return this.known;
  }

  get missing(): string[] {
    return [...this.left].sort();
  }

  total(): Total {
    return {
      value: this.left.size > 0 && !this.converted ? null : this.known,
      missing: this.missing,
      estimated: this.estimated,
    };
  }
}

/** Every currency named in any of the lists, sorted, once each. */
export function mergeMissing(...lists: readonly string[][]): string[] {
  return [...new Set(lists.flat())].sort();
}

/** What these balances are worth at `date`'s rates (null: now's).
 * `totalBase`, `missing` and `estimated` are a Total. A currency with no
 * rate keeps its own amount, with a null `amountBase`. */
export function summarizeNetWorth(
  accounts: { currency: string; balance: number }[],
  baseCurrency: string,
  rates: RateSource,
  date: string | null,
) {
  const byCurrency = new Map<string, number>();
  const sum = new Sum(baseCurrency, rates);

  for (const a of accounts) {
    byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + a.balance);
    sum.add(a.balance, a.currency, date);
  }

  const { value, missing, estimated } = sum.total();
  return {
    baseCurrency,
    totalBase: value,
    missing,
    estimated,
    byCurrency: Array.from(byCurrency.entries()).map(([currency, amount]) => ({
      currency,
      amount,
      amountBase: convertAmount(amount, currency, baseCurrency, date, rates)?.value ?? null,
    })),
  };
}

/** Expense totals grouped by day ("YYYY-MM-DD"), category and currency. */
export type SpendRow = { date: string; categoryId: string | null; currency: string; total: number };

/** How much of a budget has been spent. A budget counts every expense in
 * its category, whatever currency the transaction was logged in: spend in
 * other currencies is converted into the budget's currency at the rates of
 * the day it was spent. `convertedFrom` lists the other currencies that
 * contributed; `estimated` says whether any of those rates was estimated.
 *
 * `missing` lists those with no rate. Their spend isn't in `spent`, which
 * is then only the least that was spent (and `remaining` the most that can
 * be left). So `over: true` still holds, and `over: false` doesn't. */
export function budgetProgress(
  budget: { categoryId: string; amount: number; currency: string },
  spendRows: SpendRow[],
  rates: RateSource,
) {
  const sum = new Sum(budget.currency, rates);
  const convertedFrom = new Set<string>();
  for (const r of spendRows) {
    if (r.categoryId !== budget.categoryId) continue;
    const value = sum.add(r.total, r.currency, r.date);
    if (value !== null && r.currency !== budget.currency) convertedFrom.add(r.currency);
  }
  const spent = sum.partial;
  const amount = budget.amount;
  return {
    spent,
    convertedFrom: [...convertedFrom],
    missing: sum.missing,
    estimated: sum.estimated,
    remaining: amount - spent,
    pct: amount > 0 ? Math.min(999, (spent / amount) * 100) : 0,
    over: spent > amount,
  };
}

/** Spending by category in the base currency, largest first. A category
 * none of whose spending can be converted isn't listed; `missing` says what
 * was left out. With anything missing, `pct` is a share of only what could
 * be converted, so don't show it as a share of the spending. */
export function categorySpend<C extends { id: string }>(
  spendRows: SpendRow[],
  categories: C[],
  baseCurrency: string,
  rates: RateSource,
) {
  const sum = new Sum(baseCurrency, rates);
  const byCategory = new Map<string, { category: C | undefined; amountBase: number }>();
  for (const r of spendRows) {
    const value = sum.add(r.total, r.currency, r.date);
    if (value === null) continue;
    const key = r.categoryId ?? "uncategorized";
    const existing = byCategory.get(key) ?? {
      category: categories.find((c) => c.id === r.categoryId),
      amountBase: 0,
    };
    existing.amountBase += value;
    byCategory.set(key, existing);
  }

  const total = sum.partial;
  return {
    missing: sum.missing,
    estimated: sum.estimated,
    entries: Array.from(byCategory.values())
      .sort((a, b) => b.amountBase - a.amountBase)
      .map((e) => ({ ...e, pct: total > 0 ? (e.amountBase / total) * 100 : 0 })),
  };
}

/** Money in, out and between accounts, grouped by day ("YYYY-MM-DD"), type
 * and currency. `fees` is the sum of transfer fees (0 for income/expense). */
export type FlowRow = { date: string; type: TransactionType; currency: string; total: number; fees: number };

/** Money in and out. A transfer's amount only moves money between your own
 * accounts, but its fee genuinely leaves, so it counts as money out. */
export class Flows {
  readonly income: Sum;
  readonly expense: Sum;

  constructor(currency: string, rates: RateSource) {
    this.income = new Sum(currency, rates);
    this.expense = new Sum(currency, rates);
  }

  add(r: FlowRow) {
    if (r.type === "income") this.income.add(r.total, r.currency, r.date);
    if (r.type === "expense") this.expense.add(r.total, r.currency, r.date);
    if (r.type === "transfer") this.expense.add(r.fees, r.currency, r.date);
  }

  get missing(): string[] {
    return mergeMissing(this.income.missing, this.expense.missing);
  }

  get estimated(): boolean {
    return this.income.estimated || this.expense.estimated;
  }
}

/** Income vs expense per month in the base currency, for the `months`
 * months ending with the one `now` falls in, oldest first. Months with no
 * activity are included as zeros. Amounts with no rate are left out of
 * their month; `missing` and `estimated` cover the months returned. */
export function monthlySeries(
  rows: FlowRow[],
  months: number,
  baseCurrency: string,
  rates: RateSource,
  now: Date = new Date(),
) {
  const byMonth = new Map<string, Flows>();
  for (const r of rows) {
    const month = r.date.slice(0, 7);
    const flows = byMonth.get(month) ?? new Flows(baseCurrency, rates);
    flows.add(r);
    byMonth.set(month, flows);
  }

  const series: { month: Date; income: number; expense: number }[] = [];
  const missing: string[][] = [];
  let estimated = false;
  for (let i = months - 1; i >= 0; i--) {
    const month = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const flows = byMonth.get(monthKey(month));
    series.push({ month, income: flows?.income.partial ?? 0, expense: flows?.expense.partial ?? 0 });
    if (flows) {
      missing.push(flows.missing);
      estimated ||= flows.estimated;
    }
  }

  return { series, missing: mergeMissing(...missing), estimated };
}
