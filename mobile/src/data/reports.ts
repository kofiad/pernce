// SPDX-License-Identifier: AGPL-3.0-only
import { and, asc, desc, eq, gt, gte, lt, or, sql } from "drizzle-orm";
import {
  Flows,
  addDays,
  balanceDeltas,
  categorySpend,
  fromMinor,
  mergeMissing,
  monthEnd,
  monthStart,
  monthlySeries,
  summarizeNetWorth,
  toLocalISODate,
  type FlowRow,
  type SpendRow,
} from "@pernce/core";
import { transactions } from "../db/schema";
import { getAccountWithBalance, listAccounts } from "./accounts";
import { listCategories } from "./categories";
import { allByDay, inDayRange, type DB } from "./db";
import { baseCurrencyOf } from "./profile";
import { getRates } from "./rates";

/** SQLite grouped queries feeding core's report math. Sums are exact
 * integer minor units per currency; they're converted to major units only
 * here, where core needs to mix currencies. Results are major-unit numbers
 * for display.
 *
 * Amounts that happened on a day are grouped by that day, so each is
 * converted at its own day's rates (rates.ts); `now` says which day is
 * today. Such reads grow with the history, so they go through allByDay. */

/** Expense totals by day, category and currency for [from, to). */
export function spendRows(db: DB, from: string, to: string): SpendRow[] {
  return allByDay((range, limit) =>
    db
      .select({
        date: transactions.occurredAt,
        categoryId: transactions.categoryId,
        currency: transactions.currency,
        total: sql<number>`sum(${transactions.amount})`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.deleted, false),
          eq(transactions.type, "expense"),
          gte(transactions.occurredAt, from),
          lt(transactions.occurredAt, to),
          inDayRange(transactions.occurredAt, range),
        ),
      )
      .groupBy(transactions.occurredAt, transactions.categoryId, transactions.currency)
      .orderBy(asc(transactions.occurredAt), asc(transactions.categoryId), asc(transactions.currency))
      .limit(limit ?? -1)
      .all(),
  ).map((r) => ({ ...r, total: fromMinor(r.total, r.currency) }));
}

/** Money in, out and between accounts by day, type and currency for
 * [from, to); either bound may be open. */
function flowRows(db: DB, { from, to, categoryId }: { from?: string; to?: string; categoryId?: string }): FlowRow[] {
  return allByDay((range, limit) =>
    db
      .select({
        date: transactions.occurredAt,
        type: transactions.type,
        currency: transactions.currency,
        total: sql<number>`sum(${transactions.amount})`,
        fees: sql<number>`sum(${transactions.fee})`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.deleted, false),
          from ? gte(transactions.occurredAt, from) : undefined,
          to ? lt(transactions.occurredAt, to) : undefined,
          categoryId ? eq(transactions.categoryId, categoryId) : undefined,
          inDayRange(transactions.occurredAt, range),
        ),
      )
      .groupBy(transactions.occurredAt, transactions.type, transactions.currency)
      .orderBy(asc(transactions.occurredAt), asc(transactions.type), asc(transactions.currency))
      .limit(limit ?? -1)
      .all(),
  ).map((r) => ({ ...r, total: fromMinor(r.total, r.currency), fees: fromMinor(r.fees, r.currency) }));
}

/** Month bounds as "YYYY-MM-DD" strings: [first of month, first of next). */
export function monthRange(month: Date) {
  return { from: toLocalISODate(monthStart(month)), to: toLocalISODate(monthEnd(month)) };
}

/** Net worth now, across non-archived accounts, at today's rates. Includes
 * transactions dated in the future, like the accounts' balances. */
export function netWorth(db: DB, now: Date = new Date()) {
  const accs = listAccounts(db);
  return summarizeNetWorth(
    accs.map((a) => ({ currency: a.currency, balance: fromMinor(a.balance, a.currency) })),
    baseCurrencyOf(db),
    getRates(db, now),
    null,
  );
}

export function categorySpendForRange(db: DB, from: string, to: string, now: Date = new Date()) {
  return categorySpend(
    spendRows(db, from, to),
    listCategories(db, { includeArchived: true }),
    baseCurrencyOf(db),
    getRates(db, now),
  );
}

/** Spend split into essentials / discretionary / unclassified, in the base
 * currency. */
export function spendingTypeSplit(db: DB, from: string, to: string, now: Date = new Date()) {
  const { entries, missing } = categorySpendForRange(db, from, to, now);
  const split = { essential: 0, discretionary: 0, other: 0 };
  for (const e of entries) {
    const t = e.category?.spendingType;
    split[t === "essential" ? "essential" : t === "discretionary" ? "discretionary" : "other"] += e.amountBase;
  }
  return { ...split, missing };
}

/** Income vs expense per month (transfer fees count as expense), oldest
 * first, `months` months ending with the one `now` is in. */
export function monthlySeriesFor(db: DB, months = 6, now: Date = new Date()) {
  const from = toLocalISODate(new Date(now.getFullYear(), now.getMonth() - (months - 1), 1));
  const to = toLocalISODate(monthEnd(now));
  return monthlySeries(flowRows(db, { from, to }), months, baseCurrencyOf(db), getRates(db, now), now);
}

type Balances = { currency: string; balance: number }[];

/** What the non-archived accounts held at the end of each of `days`
 * ("YYYY-MM-DD", oldest first), per currency: their balances now, less
 * every later transaction. That's the same as adding up from the opening
 * balances, which count as if they had always been there, so it says
 * nothing reliable about the time before an account was added. Archived
 * accounts are left out of the past as they are of today's total. */
function balancesAtEndOf(db: DB, days: string[]): Balances[] {
  if (days.length === 0) return [];
  const accounts = listAccounts(db);
  const balance = new Map(accounts.map((a) => [a.id, a.balance]));
  const later = allByDay((range, limit) =>
    db
      .select({
        date: transactions.occurredAt,
        accountId: transactions.accountId,
        transferAccountId: transactions.transferAccountId,
        type: transactions.type,
        amount: sql<number>`sum(${transactions.amount})`,
        fee: sql<number>`sum(${transactions.fee})`,
        transferAmount: sql<number | null>`sum(${transactions.transferAmount})`,
      })
      .from(transactions)
      .where(and(eq(transactions.deleted, false), gt(transactions.occurredAt, days[0]), inDayRange(transactions.occurredAt, range, "desc")))
      .groupBy(transactions.occurredAt, transactions.accountId, transactions.transferAccountId, transactions.type)
      .orderBy(
        desc(transactions.occurredAt),
        asc(transactions.accountId),
        asc(transactions.transferAccountId),
        asc(transactions.type),
      )
      .limit(limit ?? -1)
      .all(),
  );

  const out: Balances[] = [];
  let next = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    for (; next < later.length && later[next].date > days[i]; next++) {
      // Linear in the sums, as in ledgerTotals().
      for (const { accountId, delta } of balanceDeltas(later[next])) {
        const b = balance.get(accountId);
        if (b !== undefined) balance.set(accountId, b - delta);
      }
    }
    const perCurrency = new Map<string, number>();
    for (const a of accounts) perCurrency.set(a.currency, (perCurrency.get(a.currency) ?? 0) + balance.get(a.id)!);
    out[i] = [...perCurrency].map(([currency, minor]) => ({ currency, balance: fromMinor(minor, currency) }));
  }
  return out;
}

/** Net worth at the end of each of `days`, each at its own day's rates. */
function netWorthAtEndOf(db: DB, days: string[], now: Date) {
  const base = baseCurrencyOf(db);
  const rates = getRates(db, now);
  return balancesAtEndOf(db, days).map((balances, i) => summarizeNetWorth(balances, base, rates, days[i]));
}

type Point = Pick<ReturnType<typeof netWorth>, "totalBase" | "missing" | "estimated">;

/** A line of net worths. Empty if any is unknown: part of a line would
 * look like all of it. */
function netWorthLine(points: Point[]) {
  const values = points.flatMap((p) => (p.totalBase === null ? [] : [p.totalBase]));
  return {
    values: values.length === points.length ? values : [],
    missing: mergeMissing(...points.map((p) => p.missing)),
    estimated: points.some((p) => p.estimated),
  };
}

/** Net worth at the end of each of the last `months` months, oldest first.
 * The last is now, the same as netWorth(). */
export function netWorthTrendFor(db: DB, months = 6, now: Date = new Date()) {
  const ends = Array.from({ length: months - 1 }, (_, i) =>
    toLocalISODate(new Date(now.getFullYear(), now.getMonth() - (months - 1) + i + 1, 0)),
  );
  return netWorthLine([...netWorthAtEndOf(db, ends, now), netWorth(db, now)]);
}

/** How net worth has changed since the end of last month: money in and out,
 * gains and losses on transfers, and currency movements. Null `change` if a
 * missing rate leaves either end incomplete; null `pct` if last month ended
 * at zero or less. */
export function netWorthChange(db: DB, now: Date = new Date()) {
  const [start] = netWorthAtEndOf(db, [toLocalISODate(new Date(now.getFullYear(), now.getMonth(), 0))], now);
  const end = netWorth(db, now);
  const missing = mergeMissing(start.missing, end.missing);
  const estimated = start.estimated || end.estimated;
  if (missing.length > 0 || start.totalBase === null || end.totalBase === null) {
    return { change: null, pct: null, missing, estimated };
  }
  const change = end.totalBase - start.totalBase;
  return { change, pct: start.totalBase > 0 ? (change / start.totalBase) * 100 : null, missing, estimated };
}

/** "This month", day by day from the 1st through `now`'s day: running
 * totals of money in and out, and net worth at the end of each day. None of
 * it includes transactions dated after today, so unlike netWorthTrendFor()
 * its last net worth can differ from netWorth(); `hasFuture` says there are
 * some. */
export function monthToDateFor(db: DB, now: Date = new Date()) {
  const days = Array.from({ length: now.getDate() }, (_, i) => toLocalISODate(new Date(now.getFullYear(), now.getMonth(), i + 1)));
  const today = days[days.length - 1];
  const byDay = new Map<string, FlowRow[]>();
  for (const r of flowRows(db, { from: days[0], to: addDays(today, 1) })) {
    const rows = byDay.get(r.date);
    if (rows) rows.push(r);
    else byDay.set(r.date, [r]);
  }
  const flows = new Flows(baseCurrencyOf(db), getRates(db, now));
  const points = days.map((day) => {
    for (const r of byDay.get(day) ?? []) flows.add(r);
    return { day, income: flows.income.partial, expense: flows.expense.partial };
  });
  const future = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.deleted, false), gt(transactions.occurredAt, today)))
    .limit(1)
    .get();
  return {
    points,
    missing: flows.missing,
    estimated: flows.estimated,
    netWorth: netWorthLine(netWorthAtEndOf(db, days, now)),
    hasFuture: !!future,
  };
}

/** Money in and out over [from, to) in the base currency; transfer fees
 * count as out. Either bound may be open. Given a category, only its income
 * or expenses. Each is null if none of it can be converted; `missing` and
 * `estimated` cover both. */
export function incomeExpenseForRange(db: DB, from?: string, to?: string, categoryId?: string, now: Date = new Date()) {
  const flows = new Flows(baseCurrencyOf(db), getRates(db, now));
  for (const r of flowRows(db, { from, to, categoryId })) flows.add(r);
  return {
    income: flows.income.total().value,
    expense: flows.expense.total().value,
    missing: flows.missing,
    estimated: flows.estimated,
  };
}

/** One account's balance (minor units) at the start of each of the last
 * `months` months, then now: `months + 1` points, oldest first. Walks back
 * from the current balance through the ledger. */
export function accountBalanceTrend(db: DB, accountId: string, months = 6, now: Date = new Date()): number[] {
  const account = getAccountWithBalance(db, accountId);
  if (!account) return [];
  const starts = Array.from({ length: months }, (_, i) =>
    toLocalISODate(new Date(now.getFullYear(), now.getMonth() - (months - 1) + i, 1)),
  );
  const rows = db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.deleted, false),
        or(eq(transactions.accountId, accountId), eq(transactions.transferAccountId, accountId)),
        gte(transactions.occurredAt, starts[0]),
      ),
    )
    .all();
  const deltas = rows.map((t) => ({
    at: t.occurredAt,
    delta: balanceDeltas(t)
      .filter((d) => d.accountId === accountId)
      .reduce((sum, d) => sum + d.delta, 0),
  }));
  const at = (start: string) => account.balance - deltas.filter((d) => d.at >= start).reduce((sum, d) => sum + d.delta, 0);
  return [...starts.map(at), account.balance];
}
