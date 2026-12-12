// SPDX-License-Identifier: AGPL-3.0-only
import { Redirect } from "expo-router";
import { syncApp, syncEnabled } from "../lib/syncFeature";

/** Settings → Sync (M26, M31, M32, M36, M38). Personal build only (lib/syncFeature.ts). */
export default function Sync() {
  if (!syncEnabled) return <Redirect href="/settings" />;
  const { SyncScreen } = syncApp();
  return <SyncScreen />;
}
