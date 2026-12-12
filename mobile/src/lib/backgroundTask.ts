import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { prepareDatabase } from "../db/client";
import { TASK } from "./backgroundWork";
import { runDueCloudBackup } from "./cloudBackups";
import { syncApp, syncEnabled } from "./syncFeature";

/** The one background task, in every build (issues #35, #36): it syncs
 * (personal build, sync on) and makes an automatic backup when one is due
 * (iCloud or Google Drive backups on). Best effort: the OS decides when it
 * runs (iOS may rarely run it at all), which is fine, since the app also
 * syncs and backs up in the foreground and on going to the background. */

// Must be defined at module scope, before the app renders, so a background
// launch finds it. Imported from the root layout.
TaskManager.defineTask(TASK, async () => {
  try {
    await prepareDatabase();
    let ok = true;
    if (syncEnabled) {
      // Never rotates keys: that needs the foreground (and on phones, the unlock).
      const result = await syncApp().requestSync({ foreground: false });
      if (result && !result.ok) ok = false;
    }
    await runDueCloudBackup();
    return ok ? BackgroundTask.BackgroundTaskResult.Success : BackgroundTask.BackgroundTaskResult.Failed;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});
