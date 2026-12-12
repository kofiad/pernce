// SPDX-License-Identifier: AGPL-3.0-only
/** The least time between two tries, so being offline doesn't mean a
 * request on every focus. */
export const RETRY_MS = 15 * 60 * 1000;

type Options = {
  /** Whether the stored rates are due a refresh (data/rates ratesStale). */
  isStale: () => boolean;
  /** Downloads and stores new rates; may reject (offline). */
  refresh: () => Promise<unknown>;
  now?: () => number;
};

/** The scheduling behind useAutoRates, free of React Native so it can be
 * tested in Node. `check()` downloads when the rates are stale, one try at a
 * time and at most every RETRY_MS; `check({ force: true })` skips the wait,
 * for when the connection has just come back. Failures are silent: stored
 * rates stay in use. Resolves once any download it started has finished. */
export function createRatesRefresher({ isStale, refresh, now = Date.now }: Options) {
  let lastTry = -Infinity;
  let busy = false;
  return async function check({ force = false }: { force?: boolean } = {}): Promise<void> {
    if (busy || (!force && now() - lastTry < RETRY_MS)) return;
    if (!isStale()) return;
    busy = true;
    lastTry = now();
    try {
      await refresh();
    } catch {
      // offline: keep the stored rates
    } finally {
      busy = false;
    }
  };
}

/** Milliseconds from `now` to the next local midnight. */
export function msToNextLocalDay(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}
