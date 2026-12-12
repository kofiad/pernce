// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect } from "react";
import { AppState } from "react-native";
import { refreshRateHistory } from "../data/rateHistory";
import { currenciesInUse } from "../data/rates";
import { db } from "../db/client";
import { useData } from "./hooks";

/** How often coming back to the app can look for new past rates. */
const FOREGROUND_MS = 60 * 60 * 1000;

/** Keeps past rates up to date in the background: at launch, when a
 * currency starts being used, and on coming back to the app. Failing
 * (offline) is silent: past amounts use estimates, and say so, until it
 * works. Mounted once, at the root. */
export function useRateHistory() {
  const currencies = useData((d) => currenciesInUse(d).join());
  useEffect(() => {
    let last = Date.now();
    const run = () => {
      last = Date.now();
      refreshRateHistory(db).catch((e: unknown) => console.warn("Couldn't save past exchange rates", e));
    };
    run();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && Date.now() - last > FOREGROUND_MS) run();
    });
    return () => sub.remove();
  }, [currencies]);
}
