import { useEffect } from "react";
import { setBackgroundWork } from "../lib/backgroundWork";
import { useData } from "../lib/hooks";
import { upgradeFromV1, useSyncTriggers } from "../lib/syncV2";
import { getV2Status } from "../sync/v2/store";

/** Mounted once at the root in the personal build: syncs on start, on
 * returning to the app and after local writes, and keeps the background
 * task registered while this device is linked. Renders nothing. */
export function SyncRuntime() {
  const state = useData(getV2Status).state;
  useEffect(() => {
    void upgradeFromV1();
  }, []);
  useSyncTriggers(state);
  useEffect(() => {
    // Best effort; not every device allows background tasks.
    setBackgroundWork("sync", state === "on").catch(() => {});
  }, [state]);
  return null;
}
