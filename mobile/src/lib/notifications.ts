import { useSyncExternalStore } from "react";
import { saveFailing, subscribeSaveHealth } from "../db/saveHealth";

/** What the bell and its panel show (pernce_design.md, notification-bell).
 * Problems that need attention now, so each one goes by itself when it's
 * over; nothing here is stored or dismissed. */
export type AppNotification = { kind: "not_saving" };

const NONE: AppNotification[] = [];
const NOT_SAVING: AppNotification[] = [{ kind: "not_saving" }];
const current = () => (saveFailing() ? NOT_SAVING : NONE);

export function useNotifications(): AppNotification[] {
  return useSyncExternalStore(subscribeSaveHealth, current, current);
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
