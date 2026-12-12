// SPDX-License-Identifier: AGPL-3.0-only
import { Redirect } from "expo-router";
import { syncApp, syncEnabled } from "../lib/syncFeature";

/** Settings → Sync → Linked devices (M34, W34). Personal build only. */
export default function SyncDevices() {
  if (!syncEnabled) return <Redirect href="/settings" />;
  const { LinkedDevices } = syncApp();
  return <LinkedDevices />;
}
