// SPDX-License-Identifier: AGPL-3.0-only
/** How saving the web app's in-memory database is going (client.web.ts).
 * Always fine on phones, where SQLite writes to its own file. */
let stopped = false;
let failing = false;
const listeners = new Set<() => void>();

function changed() {
  for (const l of listeners) l();
}

/** The database in memory is damaged, so saving stopped for good. The last
 * good copy stays saved; the app shows a screen asking for a reload rather
 * than take entries it can't keep. */
export function stopSaving() {
  stopped = true;
  changed();
}

export const savingStopped = () => stopped;

/** The database in memory is good, but the browser keeps refusing to store
 * it. Saving goes on trying; the notification bell says so until a save
 * works (lib/notifications.ts). */
export function setSaveFailing(next: boolean) {
  if (failing === next) return;
  failing = next;
  changed();
}

export const saveFailing = () => failing;

export function subscribeSaveHealth(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
