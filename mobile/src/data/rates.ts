// SPDX-License-Identifier: AGPL-3.0-only
import { and, asc, eq, or, sql } from "drizzle-orm";
import {
  CURRENCIES,
  FX_API_URLS,
  FX_SOURCE,
  MAX_RATE_AGE_DAYS,
  VOLATILE_CURRENCIES,
  addDays,
  daysBetween,
  parseUsdQuotes,
  rateDateFor,
  toLocalISODate,
  type Rate,
  type RateSource,
} from "@pernce/core";
import { accounts, budgets, fxHistory, fxRates, rateOverrides, transactions } from "../db/schema";
import { notifyChange } from "./changes";
import { totalChanges, type DB } from "./db";
import { newId } from "./ids";
import { newRowStamps, stamp } from "./meta";
import { baseCurrencyOf } from "./profile";

const CODES = CURRENCIES.map((c) => c.code);

function parseRate(s: string): number | null {
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

type RateMap = Map<string, number>;
/** currency -> rate date -> rate; null where there is none for that date. */
export type RateHistory = Map<string, Map<string, number | null>>;

/** Which rate applies on a date:
 *
 * - Today, later, or now (null): today's. A manual rate wins.
 * - Before today: the market rate of the latest rate date on or before it
 *   (core rateDateFor). If that date has no rate, the one before it, up to
 *   MAX_RATE_AGE_DAYS back. Manual rates don't apply: only today's is known,
 *   so changing it would change the past.
 * - Before today with none of those, or while one isn't downloaded yet: an
 *   estimate. The nearest past rate, else today's market rate, else the
 *   manual one.
 * - Otherwise there's no rate. */
export function createRateSource(opts: { today: string; market: RateMap; manual: RateMap; history: RateHistory }): RateSource {
  const { today, market, manual, history } = opts;
  const found = new Map<string, Rate | null>();

  function past(currency: string, date: string): Rate | null {
    const saved = history.get(currency);
    for (let d = rateDateFor(date); d !== null && daysBetween(d, date) <= MAX_RATE_AGE_DAYS; d = rateDateFor(addDays(d, -1))) {
      const rate = saved?.get(d);
      // Not downloaded: an older one may do for now, but only as an estimate.
      if (rate === undefined) break;
      if (rate !== null) return { rateToUsd: rate, estimated: false };
    }
    let nearest: { rate: number; days: number } | null = null;
    for (const [d, rate] of saved ?? []) {
      const days = Math.abs(daysBetween(d, date));
      // Oldest first, so of two as near, the earlier one.
      if (rate !== null && (nearest === null || days < nearest.days)) nearest = { rate, days };
    }
    const rateToUsd = nearest?.rate ?? market.get(currency) ?? manual.get(currency);
    return rateToUsd === undefined ? null : { rateToUsd, estimated: true };
  }

  return {
    on(currency, date) {
      if (date === null || date >= today) {
        const rateToUsd = manual.get(currency) ?? market.get(currency);
        return rateToUsd === undefined ? null : { rateToUsd, estimated: false };
      }
      const key = `${currency} ${date}`;
      let rate = found.get(key);
      if (rate === undefined) {
        rate = past(currency, date);
        found.set(key, rate);
      }
      return rate;
    },
  };
}

const sourceCache = new WeakMap<object, { changes: number; today: string; source: RateSource }>();

/** Every conversion's rates (createRateSource). A screen asks for them many
 * times per refresh, so they're kept until anything is written or the day
 * changes. */
export function getRates(db: DB, now: Date = new Date()): RateSource {
  const today = toLocalISODate(now);
  const changes = totalChanges(db);
  const hit = sourceCache.get(db);
  if (hit && hit.changes === changes && hit.today === today) return hit.source;

  const market: RateMap = new Map();
  for (const r of db.select().from(fxRates).all()) {
    const n = parseRate(r.rateToUsd);
    if (n) market.set(r.currency, n);
  }
  const manual: RateMap = new Map();
  for (const r of db.select().from(rateOverrides).where(eq(rateOverrides.deleted, false)).all()) {
    const n = parseRate(r.rateToUsd);
    if (n) manual.set(r.currency, n);
  }
  const source = createRateSource({ today, market, manual, history: rateHistory(db) });
  if (changes !== undefined) sourceCache.set(db, { changes, today, source });
  return source;
}

/** Saved past rates, oldest first. */
export function rateHistory(db: DB): RateHistory {
  const history: RateHistory = new Map();
  // A currency at a time: each is a few hundred rows at most (core
  // rateDates), read through the primary key.
  const currencies = db.selectDistinct({ currency: fxHistory.currency }).from(fxHistory).all();
  const rows = currencies.flatMap(({ currency }) =>
    db
      .select({ currency: fxHistory.currency, date: fxHistory.date, rateToUsd: fxHistory.rateToUsd })
      .from(fxHistory)
      .where(eq(fxHistory.currency, currency))
      .orderBy(asc(fxHistory.date))
      .all(),
  );
  for (const r of rows) {
    let dates = history.get(r.currency);
    if (!dates) history.set(r.currency, (dates = new Map()));
    dates.set(r.date, r.rateToUsd === null ? null : parseRate(r.rateToUsd));
  }
  return history;
}

/** Every currency something could be converted from or to, sorted.
 *
 * Read after every write (the root's useRateHistory), so it never scans the
 * transactions. A transaction is in its account's currency, and a transfer
 * arrives in its destination's (core resolveTransactionInput), so their
 * currencies are those of the accounts they touch: live ones, plus deleted
 * ones that live transactions still use, found through the account indexes.
 * A transaction whose account this device doesn't have (a sync record it
 * couldn't apply) isn't counted. */
export function currenciesInUse(db: DB): string[] {
  const used = new Set([baseCurrencyOf(db)]);
  const add = (rows: { c: string | null }[]) => rows.forEach((r) => r.c && used.add(r.c));
  const live = (column: typeof transactions.accountId | typeof transactions.transferAccountId) =>
    sql`exists (select 1 from ${transactions} where ${column} = ${accounts.id} and ${transactions.deleted} = 0)`;
  add(
    db
      .selectDistinct({ c: accounts.currency })
      .from(accounts)
      .where(or(eq(accounts.deleted, false), live(transactions.accountId), live(transactions.transferAccountId)))
      .all(),
  );
  add(db.selectDistinct({ c: budgets.currency }).from(budgets).where(eq(budgets.deleted, false)).all());
  return [...used].sort();
}

/** Currencies in use with a manual rate, which applies from today: past
 * values use market rates, so a chart can jump between the two. */
export function manualCurrencies(db: DB): string[] {
  const used = currenciesInUse(db);
  if (used.length < 2) return [];
  return listRates(db)
    .filter((r) => r.override && used.includes(r.currency))
    .map((r) => r.currency)
    .sort();
}

export type RateInfo = {
  currency: string;
  /** What reports use. Null if this currency has no rate at all yet. */
  effective: number | null;
  market: { rateToUsd: number; source: string; fetchedAt: string } | null;
  override: { id: string; rateToUsd: number } | null;
};

export function listRates(db: DB): RateInfo[] {
  const market = new Map(db.select().from(fxRates).all().map((r) => [r.currency, r]));
  const overrides = new Map(
    db
      .select()
      .from(rateOverrides)
      .where(eq(rateOverrides.deleted, false))
      .all()
      .map((r) => [r.currency, r]),
  );
  return CODES.filter((c) => c !== "USD").map((currency) => {
    const m = market.get(currency);
    const o = overrides.get(currency);
    const mRate = m ? parseRate(m.rateToUsd) : null;
    const oRate = o ? parseRate(o.rateToUsd) : null;
    return {
      currency,
      effective: oRate ?? mRate,
      market: m && mRate ? { rateToUsd: mRate, source: m.source, fetchedAt: m.fetchedAt } : null,
      override: o && oRate ? { id: o.id, rateToUsd: oRate } : null,
    };
  });
}

/** Market rates older than this are called stale. */
export const STALE_RATE_DAYS = 7;

export type RateWarning = "none" | "stale" | "volatile";

/** Whether the rate a currency would be converted at deserves a warning:
 * none at all; a market rate that has gone stale; or a currency whose
 * market rate is unreliable. A manual rate silences all of these but
 * "none". USD never warns. */
export function rateWarning(currency: string, info: RateInfo | undefined, now = new Date()): RateWarning | null {
  if (currency === "USD") return null;
  if (!info || info.effective === null) return "none";
  if (info.override) return null;
  if (VOLATILE_CURRENCIES.includes(currency)) return "volatile";
  if (info.market && now.getTime() - new Date(info.market.fetchedAt).getTime() > STALE_RATE_DAYS * 86_400_000) return "stale";
  return null;
}

/** Newest fetch time across market rates, or null if never fetched. */
export function lastRatesFetch(db: DB): string | null {
  let latest: string | null = null;
  for (const r of db.select({ fetchedAt: fxRates.fetchedAt }).from(fxRates).all()) {
    if (!latest || r.fetchedAt > latest) latest = r.fetchedAt;
  }
  return latest;
}

/** How old fetched rates may get before a device looks for new ones. */
const STALE_MS = 12 * 60 * 60 * 1000;

/** Whether rates last fetched at `last` (ISO) are due a refresh at `now`:
 * none yet, fetched on an earlier local day, or over 12 hours old. The
 * free API publishes once a day, so this keeps two devices at most a few
 * hours apart instead of however long an app stays open. */
export function ratesStale(last: string | null, now: Date = new Date()): boolean {
  if (!last) return true;
  const at = new Date(last);
  if (Number.isNaN(at.getTime())) return true;
  return toLocalISODate(at) !== toLocalISODate(now) || now.getTime() - at.getTime() >= STALE_MS;
}

/** Whether market rates can move a total held in `currencies` and shown in
 * `base`: something needs converting, and a currency it goes through has no
 * manual rate. Conversions go via USD, so the base currency counts too. */
export function marketRatesMatter(db: DB, currencies: readonly string[], base: string): boolean {
  if (currencies.every((c) => c === base)) return false;
  const manual = new Set(
    db
      .select({ currency: rateOverrides.currency })
      .from(rateOverrides)
      .where(eq(rateOverrides.deleted, false))
      .all()
      .map((r) => r.currency),
  );
  return [...currencies, base].some((c) => c !== "USD" && !manual.has(c));
}

export function storeMarketRates(db: DB, ratesToUsd: Record<string, number>, source: string, fetchedAt: string) {
  db.transaction((tx) => {
    for (const [currency, rate] of Object.entries(ratesToUsd)) {
      if (currency === "USD" || !Number.isFinite(rate) || rate <= 0) continue;
      const values = { currency, rateToUsd: String(rate), source, fetchedAt };
      tx.insert(fxRates).values(values).onConflictDoUpdate({ target: fxRates.currency, set: values }).run();
    }
  });
  notifyChange();
}

/** Fetches today's rates straight from the free API (primary, then the
 * mirror) and stores them. Throws if both are unreachable; the stored
 * rates stay in use, so offline just means slightly stale numbers. */
export async function refreshMarketRates(db: DB, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  let json: unknown = null;
  for (const url of FX_API_URLS) {
    try {
      const res = await fetchImpl(url);
      if (!res.ok) continue;
      json = await res.json();
      break;
    } catch {
      // try the mirror
    }
  }
  if (json === null) throw new Error("Couldn't reach the exchange rate service. Using saved rates.");
  const rates = parseUsdQuotes(json, CODES);
  storeMarketRates(db, rates, FX_SOURCE, new Date().toISOString());
  return Object.keys(rates);
}

/** A hand-set rate: 1 `currency` = `rateToUsd` USD. Wins over fetched rates. */
export function setRateOverride(db: DB, currency: string, rateToUsd: number) {
  if (currency === "USD") throw new Error("USD is always 1");
  if (!CODES.includes(currency as (typeof CODES)[number])) throw new Error(`Unsupported currency "${currency}"`);
  if (!Number.isFinite(rateToUsd) || rateToUsd <= 0) throw new Error("Rate must be a positive number");
  const existing = db
    .select()
    .from(rateOverrides)
    .where(and(eq(rateOverrides.currency, currency), eq(rateOverrides.deleted, false)))
    .get();
  if (existing) {
    db.update(rateOverrides)
      .set({ rateToUsd: String(rateToUsd), updatedAt: stamp(db) })
      .where(eq(rateOverrides.id, existing.id))
      .run();
  } else {
    db.insert(rateOverrides)
      .values({ id: newId(), ...newRowStamps(db), currency, rateToUsd: String(rateToUsd) })
      .run();
  }
  notifyChange();
}

export function clearRateOverride(db: DB, currency: string) {
  db.update(rateOverrides)
    .set({ deleted: true, updatedAt: stamp(db) })
    .where(and(eq(rateOverrides.currency, currency), eq(rateOverrides.deleted, false)))
    .run();
  notifyChange();
}
