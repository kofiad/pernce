import { useMemo, useSyncExternalStore } from "react";
import { backupDue } from "../data/backupReminder";
import { roundingReviewPending } from "../data/precision";
import { saveFailing, subscribeSaveHealth } from "../db/saveHealth";
import { useData } from "./hooks";

/** What the bell and its panel show (pernce_design.md, notification-bell):
 * - `not_saving`: a problem. It goes by itself when it's over, and can't be
 *   dismissed.
 * - `backup_due`: a reminder (data/backupReminder.ts). An export clears it
 *   and "Not now" hides it for a while.
 * - `rounded`: sync brought in older amounts that had to be rounded
 *   (data/precision.ts). Looking at the list clears it. */
export type AppNotification = { kind: "not_saving" | "backup_due" | "rounded" };

/** The browser keeps refusing to save. The only thing that opens the panel
 * by itself. */
export function useNotSaving(): boolean {
  return useSyncExternalStore(subscribeSaveHealth, saveFailing, saveFailing);
}

export function useNotifications(): AppNotification[] {
  const notSaving = useNotSaving();
  const due = useData((d) => backupDue(d));
  const rounded = useData(roundingReviewPending);
  return useMemo(() => {
    const items: AppNotification[] = [];
    if (notSaving) items.push({ kind: "not_saving" });
    // One request to export at a time: the problem's has the same button.
    else if (due) items.push({ kind: "backup_due" });
    if (rounded) items.push({ kind: "rounded" });
    return items;
  }, [notSaving, due, rounded]);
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
