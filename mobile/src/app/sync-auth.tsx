// SPDX-License-Identifier: AGPL-3.0-only
import { Redirect } from "expo-router";
import { syncApp, syncEnabled } from "../lib/syncFeature";

/** Settings → Sync → create an account, recover, start over (M27, M28,
 * M30, M35, M37). Personal build only (lib/syncFeature.ts). */
export default function SyncAuth() {
  if (!syncEnabled) return <Redirect href="/settings" />;
  const { SyncAuthScreen } = syncApp();
  return <SyncAuthScreen />;
}
