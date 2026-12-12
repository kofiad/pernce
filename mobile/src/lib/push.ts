// SPDX-License-Identifier: AGPL-3.0-only
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { useEffect } from "react";
import { Platform } from "react-native";
import { db, prepareDatabase } from "../db/client";
import { getPushTokenSent, setPushTokenSent } from "../sync/v2/store";
import { requestSync, syncV2 } from "./syncV2";

/** Silent push that wakes this device when another device stores a sync
 * batch (#32, docs/sync-v2-plan.md, research §7.5). The server sends a
 * `content-available` data push through Expo; there is no visible
 * notification. Best-effort: iOS throttles background pushes and never
 * delivers them to a force-quit app, Android may defer them under Doze, so
 * the app still syncs on open, on foreground, after an edit and on a 60 s
 * foreground fallback. The web has no push and isn't wired here.
 *
 * Imported by the root layout, so the background task is defined at module
 * scope before the first render, as a background launch needs. */

const PUSH_TASK = "pernce-push-sync";

if (Platform.OS !== "web") {
  /** Kept out of the user's way: a wake push shows nothing. */
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });

  /** Runs when a wake push arrives while the app is backgrounded (iOS) or
   * in the background/killed (Android data message); registered by
   * registerForPush(). */
  TaskManager.defineTask(PUSH_TASK, async () => {
    try {
      await prepareDatabase();
      // Never rotates keys: that needs the foreground (and the unlock).
      await requestSync({ foreground: false });
    } catch {
      // Best-effort; the next open or poll catches up.
    }
  });
}

/** Gets this device's Expo push token and registers it with the server, so
 * other devices can wake it. Never prompts (the wake push is silent and
 * needs no alert permission) and never throws: a simulator, a missing EAS
 * project id or a network error just means no push, and the device falls
 * back to the foreground poll. The sent token is remembered (and cleared on
 * sign-out by clearV2), so an unchanged one isn't re-sent each launch. */
export async function registerForPush(): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    if (!projectId) return;
    await Notifications.registerTaskAsync(PUSH_TASK);
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!token || getPushTokenSent(db) === token) return;
    await syncV2.api.pushToken(token);
    setPushTokenSent(db, token);
  } catch {
    // No push on this device; the foreground poll still syncs.
  }
}

/** Mounted in SyncRuntime: while this device is linked, register for push
 * and sync whenever a wake push arrives in the foreground. Does nothing on
 * the web or while sync is off. */
export function usePushWake(state: string): void {
  useEffect(() => {
    if (state !== "on" || Platform.OS === "web") return;
    void registerForPush();
    const sub = Notifications.addNotificationReceivedListener(() => {
      void requestSync({ foreground: true });
    });
    return () => sub.remove();
  }, [state]);
}
