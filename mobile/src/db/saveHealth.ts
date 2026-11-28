/** Whether the web app had to stop saving because the database in memory
 * is damaged (client.web.ts). The last good copy stays saved; the app
 * shows a screen asking for a reload rather than take entries it can't
 * keep. Always false on phones, where SQLite writes to its own file. */
let stopped = false;
const listeners = new Set<() => void>();

export function stopSaving() {
  stopped = true;
  for (const l of listeners) l();
}

export const savingStopped = () => stopped;

export function subscribeSaveHealth(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
