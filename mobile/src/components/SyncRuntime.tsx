// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect } from "react";
import { setBackgroundWork } from "../lib/backgroundWork";
import { useData } from "../lib/hooks";
import { usePushWake } from "../lib/push";
import { upgradeFromV1, useSyncTriggers } from "../lib/syncV2";
import { getV2Status } from "../sync/v2/store";

/** Mounted once at the root: syncs on start, on returning to the app,
 * after local writes and on a silent push, and keeps the background task
 * registered while this device is linked. Renders nothing. */
export function SyncRuntime() {
  const state = useData(getV2Status).state;
  useEffect(() => {
    void upgradeFromV1();
  }, []);
  useSyncTriggers(state);
  usePushWake(state);
  useEffect(() => {
    // Best effort; not every device allows background tasks.
    setBackgroundWork("sync", state === "on").catch(() => {});
  }, [state]);
  return null;
}
