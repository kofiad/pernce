import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { lastRatesFetch, ratesStale, refreshMarketRates } from "../data/rates";
import { db } from "../db/client";

/** The least time between two tries, so being offline doesn't mean a
 * request on every focus. */
const RETRY_MS = 15 * 60 * 1000;
/** How often an app left open checks whether its rates have gone stale
 * (it only reads the database; nothing is fetched unless they have). */
const TICK_MS = 30 * 60 * 1000;

/** Keeps today's market rates fresh on this device: at launch, on coming
 * back to the app (a browser tab regaining focus or going back online),
 * and while it stays open, whenever the stored ones are from an earlier day
 * or over 12 hours old (ratesStale). Rates don't sync, so this is what
 * keeps two devices' totals together. Failing (offline) is silent: stored
 * rates stay in use. Mounted once, at the root. */
export function useAutoRates() {
  useEffect(() => {
    let lastTry = 0;
    let busy = false;
    const check = () => {
      if (busy || Date.now() - lastTry < RETRY_MS) return;
      if (!ratesStale(lastRatesFetch(db))) return;
      busy = true;
      lastTry = Date.now();
      refreshMarketRates(db)
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    };
    check();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    const tick = setInterval(() => {
      if (AppState.currentState === "active") check();
    }, TICK_MS);
    // Browsers only; phones use AppState above.
    if (Platform.OS === "web") {
      window.addEventListener("focus", check);
      window.addEventListener("online", check);
    }
    return () => {
      sub.remove();
      clearInterval(tick);
      if (Platform.OS === "web") {
        window.removeEventListener("focus", check);
        window.removeEventListener("online", check);
      }
    };
  }, []);
}
