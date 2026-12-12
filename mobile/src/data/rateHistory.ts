// SPDX-License-Identifier: AGPL-3.0-only
import { FX_SOURCE, daysBetween, fxApiUrlsFor, parseDatedUsdQuotes, rateDates } from "@pernce/core";
import { fxHistory } from "../db/schema";
import { notifyChange } from "./changes";
import type { DB } from "./db";
import { currenciesInUse, rateHistory } from "./rates";

/** Downloads past market rates (fx_history), which past amounts are
 * converted at (rates.ts).
 *
 * Privacy: every app that uses more than one currency asks for the same
 * dates (core rateDates), newest first, and each file holds every currency.
 * Never choose dates from the user's data: the host could learn from them
 * when the user has transactions. */

/** A date with no file on either host is taken to have none after this. */
const ABSENT_AFTER_DAYS = 7;
/** Failures in a row (offline, say) before it stops until it's next asked. */
const MAX_FAILURES = 3;
/** Files between refreshes of the screens, each of which re-runs every query. */
const NOTIFY_EVERY = 25;
const TIMEOUT_MS = 20_000;

type Result = { kind: "rates"; rates: Record<string, number> } | { kind: "absent" } | { kind: "failed" };

/** One date's rates. "absent" only if every host says it has no such file:
 * any other failure may work next time. */
async function fetchDate(date: string, codes: readonly string[], fetchImpl: typeof fetch): Promise<Result> {
  let absent = true;
  for (const url of fxApiUrlsFor(date)) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, { signal: abort.signal });
      if (res.ok) return { kind: "rates", rates: parseDatedUsdQuotes(await res.json(), date, codes) };
      if (res.status !== 404) absent = false;
    } catch {
      absent = false;
    } finally {
      clearTimeout(timer);
    }
  }
  return { kind: absent ? "absent" : "failed" };
}

let generation = 0;

/** Stops the download, for when local data is deleted. A reply already on
 * its way isn't saved. */
export function cancelRateHistory() {
  generation++;
}

/** Downloads what's missing, one file at a time. What it has is saved as it
 * goes, so it carries on from there next time. */
export async function downloadRateHistory(
  db: DB,
  { fetchImpl = fetch, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<{ saved: number }> {
  const run = generation;
  const used = currenciesInUse(db);
  const codes = used.filter((c) => c !== "USD");
  let saved = 0;
  if (used.length < 2) return { saved };
  const have = rateHistory(db);
  // The API's days are UTC ones.
  const today = now.toISOString().slice(0, 10);

  let failures = 0;
  try {
    for (const date of rateDates(today)) {
      const needed = codes.filter((c) => !have.get(c)?.has(date));
      if (needed.length === 0) continue;
      const result = await fetchDate(date, needed, fetchImpl);
      if (run !== generation) return { saved };
      if (result.kind === "failed") {
        if (++failures >= MAX_FAILURES) break;
        continue;
      }
      failures = 0;
      // Too recent to say: it may not be published yet.
      if (result.kind === "absent" && daysBetween(date, today) < ABSENT_AFTER_DAYS) continue;
      const rates = result.kind === "rates" ? result.rates : {};
      db.transaction((tx) => {
        for (const currency of needed) {
          const rate = rates[currency];
          const values = rate === undefined ? { rateToUsd: null, source: null } : { rateToUsd: String(rate), source: FX_SOURCE };
          tx.insert(fxHistory).values({ date, currency, ...values }).onConflictDoNothing().run();
        }
      });
      if (++saved % NOTIFY_EVERY === 0) notifyChange();
    }
  } finally {
    if (run === generation && saved % NOTIFY_EVERY !== 0) notifyChange();
  }
  return { saved };
}

/** A run in progress per database, and whether it was asked again. */
const runs = new WeakMap<DB, { running: Promise<void>; again: boolean }>();

/** Downloads what's missing in the background. Asked during a run (a
 * currency was added, say), it goes round once more. */
export function refreshRateHistory(db: DB, fetchImpl?: typeof fetch): Promise<void> {
  const current = runs.get(db);
  if (current) {
    current.again = true;
    return current.running;
  }
  const run = { running: Promise.resolve(), again: false };
  const loop = async () => {
    do {
      run.again = false;
      await downloadRateHistory(db, { fetchImpl });
    } while (run.again);
  };
  run.running = loop().finally(() => {
    runs.delete(db);
  });
  runs.set(db, run);
  return run.running;
}
