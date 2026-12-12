import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { cloudBackupsSupported } from "./cloudProvider";
import { syncEnabled } from "./syncFeature";

/** Registering the one background task (lib/backgroundTask.ts defines it)
 * while anything wants it: sync being on, or automatic cloud backups. Kept
 * apart from the task itself so the backup code can call it without an
 * import cycle. */

// Keeps the pre-rename name: the app was renamed in place, and a task the OS
// already has registered under this name is found (and can be unregistered)
// rather than orphaned. Never shown to anyone.
export const TASK = "perance-sync";

/** null: not reported yet this launch. Nothing is unregistered until every
 * kind this build has reported, so a launch doesn't drop and re-add it. */
const wanted: { sync: boolean | null; backup: boolean | null } = {
  sync: syncEnabled ? null : false,
  backup: cloudBackupsSupported ? null : false,
};
let queue: Promise<void> = Promise.resolve();

/** Calls run one after another. */
export function setBackgroundWork(kind: keyof typeof wanted, enabled: boolean): Promise<void> {
  wanted[kind] = enabled;
  queue = queue.then(apply, apply);
  return queue;
}

async function apply() {
  // Browsers have no background tasks; the web app syncs while it's open.
  if (Platform.OS === "web") return;
  const values = Object.values(wanted);
  const enabled = values.includes(true);
  if (!enabled && values.includes(null)) return;
  const registered = await TaskManager.isTaskRegisteredAsync(TASK);
  if (enabled && !registered) {
    if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available) return;
    // Minutes; the OS treats it as a lower bound.
    await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 60 });
  } else if (!enabled && registered) {
    await BackgroundTask.unregisterTaskAsync(TASK);
  }
}
