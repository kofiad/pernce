// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { toLocalISODate } from "@pernce/core";
import { notifyChange } from "../data/changes";
import { lastRatesFetch, ratesStale, refreshMarketRates } from "../data/rates";
import { db } from "../db/client";
import { createRatesRefresher, msToNextLocalDay } from "./ratesRefresher";

/** How often an app left open checks whether its rates have gone stale
 * (it only reads the database; nothing is fetched unless they have). */
const TICK_MS = 30 * 60 * 1000;

/** Keeps today's market rates fresh on this device: at launch, on coming
 * back to the app (a browser tab regaining focus or going back online),
 * and while it stays open, whenever the stored ones are from an earlier day
 * or over 12 hours old (ratesStale). Rates don't sync, so this is what
 * keeps two devices' totals together. Failing (offline) is silent: stored
 * rates stay in use. Also re-renders the app when the local day changes,
 * so labels like Home's "Rates today" (M05j) don't outlive their day when
 * nothing else changes. Mounted once, at the root. */
export function useAutoRates() {
  useEffect(() => {
    const refresh = createRatesRefresher({
      isStale: () => ratesStale(lastRatesFetch(db)),
      refresh: () => refreshMarketRates(db),
    });
    let day = toLocalISODate(new Date());
    const newDay = () => {
      const today = toLocalISODate(new Date());
      if (today === day) return;
      day = today;
      notifyChange();
    };
    const check = () => {
      newDay();
      void refresh();
    };

    // Timers stop while a phone app is in the background, so coming back
    // checks the day too.
    let midnight: ReturnType<typeof setTimeout>;
    const atMidnight = () => {
      midnight = setTimeout(() => {
        check();
        atMidnight();
      }, msToNextLocalDay() + 1000);
    };
    atMidnight();

    check();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    const tick = setInterval(() => {
      if (AppState.currentState === "active") check();
    }, TICK_MS);
    // Browsers only; phones use AppState above. Coming back online skips
    // the wait between tries: that's when a download can work again.
    const online = () => {
      newDay();
      void refresh({ force: true });
    };
    if (Platform.OS === "web") {
      window.addEventListener("focus", check);
      window.addEventListener("online", online);
    }
    return () => {
      sub.remove();
      clearInterval(tick);
      clearTimeout(midnight);
      if (Platform.OS === "web") {
        window.removeEventListener("focus", check);
        window.removeEventListener("online", online);
      }
    };
  }, []);
}
