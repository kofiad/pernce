// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { backupDue } from "../data/backupReminder";
import { saveFailing, subscribeSaveHealth } from "../db/saveHealth";
import { useData } from "./hooks";

/** What the bell and its panel show (pernce_design.md, notification-bell):
 * - `not_saving`: a problem. It goes by itself when it's over, and can't be
 *   dismissed.
 * - `backup_due`: a reminder (data/backupReminder.ts). An export clears it
 *   and "Not now" hides it for a while. */
export type AppNotification = { kind: "not_saving" | "backup_due" };

/** The browser keeps refusing to save. The only thing that opens the panel
 * by itself. */
export function useNotSaving(): boolean {
  return useSyncExternalStore(subscribeSaveHealth, saveFailing, saveFailing);
}

/** How often a reminder that falls due with nothing written is looked for. */
const RECHECK_MS = 60 * 60 * 1000;

/** Moves on every hour and on coming back to the app: the backup reminder
 * depends on the time as well as the data, and data reads only re-run after
 * a write. */
function useClock(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const timer = setInterval(bump, RECHECK_MS);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") bump();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);
  return tick;
}

export function useNotifications(): AppNotification[] {
  const notSaving = useNotSaving();
  const clock = useClock();
  const due = useData((d) => backupDue(d), [clock]);
  return useMemo(() => {
    const items: AppNotification[] = [];
    if (notSaving) items.push({ kind: "not_saving" });
    // One request to export at a time: the problem's has the same button.
    else if (due) items.push({ kind: "backup_due" });
    return items;
  }, [notSaving, due]);
}

/** `auto`: the panel opened by itself, so it mustn't take focus. */
export type PanelState = "closed" | "open" | "auto";
let panel: PanelState = "closed";
const listeners = new Set<() => void>();

export function setNotificationPanel(next: PanelState) {
  panel = next;
  for (const l of listeners) l();
}

const getPanel = () => panel;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useNotificationPanel = () => useSyncExternalStore(subscribe, getPanel, getPanel);

/** The bell: opens the panel, or closes it if it's open. */
export const toggleNotificationPanel = () => setNotificationPanel(panel === "closed" ? "open" : "closed");
