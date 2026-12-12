// SPDX-License-Identifier: AGPL-3.0-only
import { Redirect } from "expo-router";
import { syncApp, syncEnabled } from "../lib/syncFeature";

/** Settings → Sync → link a device (M29, M33, W29, W33). Personal build only. */
export default function SyncLink() {
  if (!syncEnabled) return <Redirect href="/settings" />;
  const { SyncLinkScreen } = syncApp();
  return <SyncLinkScreen />;
}
