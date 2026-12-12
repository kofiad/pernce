// SPDX-License-Identifier: AGPL-3.0-only
/** Free, keyless exchange rate API (updated daily), CDN hosted, with a
 * mirror. https://github.com/fawazahmed0/exchange-api
 * The app fetches these itself. The server's daily cron does too, for
 * /api/fx, so both agree on the source and on how to read it. */
export const FX_API_URLS = [
  "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json",
  "https://latest.currency-api.pages.dev/v1/currencies/usd.json",
] as const;

export const FX_SOURCE = "fawazahmed0";

/** The same file as it was published on a past date ("YYYY-MM-DD"). */
export function fxApiUrlsFor(date: string): string[] {
  return [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/usd.json`,
    `https://${date}.currency-api.pages.dev/v1/currencies/usd.json`,
  ];
}

/** The first date the API has a file for. */
export const RATE_HISTORY_START = "2024-03-02";

/** How far back from a past date its rate can be. */
export const MAX_RATE_AGE_DAYS = 14;

const DAY_MS = 86_400_000;
const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);

export function addDays(date: string, days: number): string {
  return new Date(utc(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b`; negative if `b` is earlier. */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / DAY_MS);
}

/** Past rates are kept for these dates only: every Monday, the last day of
 * each month, and the API's first. The calendar is the same for everyone,
 * so which files are fetched says nothing about anyone's transactions. */
export function isRateDate(date: string): boolean {
  if (date <= RATE_HISTORY_START) return date === RATE_HISTORY_START;
  return new Date(utc(date)).getUTCDay() === 1 || addDays(date, 1).endsWith("-01");
}

/** The latest rate date on or before `date`, or null before the first (or
 * if it isn't a date: one being typed, say). */
export function rateDateFor(date: string): string | null {
  if (Number.isNaN(utc(date))) return null;
  for (let d = date; d >= RATE_HISTORY_START; d = addDays(d, -1)) if (isRateDate(d)) return d;
  return null;
}

/** Every rate date up to and including `until`, newest first. */
export function rateDates(until: string): string[] {
  const out: string[] = [];
  for (let d = rateDateFor(until); d !== null; d = rateDateFor(addDays(d, -1))) out.push(d);
  return out;
}

/** parseUsdQuotes() for a past date's file. Throws if the file says it's
 * from another day. */
export function parseDatedUsdQuotes(json: unknown, date: string, codes: readonly string[]): Record<string, number> {
  const actual = (json as { date?: unknown } | null)?.date;
  if (actual !== date) throw new Error(`Expected exchange rates for ${date}, got ${String(actual)}`);
  return parseUsdQuotes(json, codes);
}

/** Reads the API's `{ usd: { ghs: 12.3, ... } }` payload (1 USD -> X) and
 * returns 1 X -> USD for each of `codes` it has a usable rate for. USD
 * itself is skipped (it's always 1). Anything malformed is left out rather
 * than stored as NaN or Infinity. */
export function parseUsdQuotes(json: unknown, codes: readonly string[]): Record<string, number> {
  const usd = (json as { usd?: unknown } | null)?.usd;
  if (!usd || typeof usd !== "object") throw new Error("Unexpected exchange rate API response");
  const quotes = usd as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const code of codes) {
    if (code === "USD") continue;
    const rate = quotes[code.toLowerCase()];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) continue;
    out[code] = 1 / rate;
  }
  return out;
}
