// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { db } from "../db/client";
import { useData } from "../lib/hooks";
import { syncV2, timeAgo } from "../lib/syncV2";
import { useTheme } from "../lib/theme";
import { forget } from "../sync/v2/account";
import { getV2Status } from "../sync/v2/store";
import { Dot, Group, GroupLabel, Inline, Row, T } from "./ui";

/** Settings' Sync group (M23). English only, like the other sync screens,
 * which were written for the personal build; translating them is still to
 * do (docs/web-deployment.md, "Owner checklist"). */
export function SyncSettingsGroup() {
  const { c } = useTheme();
  const sync = useData(getV2Status);
  const failing = sync.state === "on" && sync.lastError !== null;
  const value =
    sync.state === "off" ? (
      "Off"
    ) : (
      <Inline gap={6}>
        <Dot color={failing ? c.negative : sync.state === "on" ? c.positive : sync.state === "keys_expired" ? c.warning : c.negative} />
        <T variant="row" color={c.stone}>
          {failing ? "Couldn’t sync" : sync.state === "on" ? timeAgo(sync.lastSyncAt) : sync.state === "keys_expired" || sync.state === "keys_untrusted" ? "Paused" : "Logged out"}
        </T>
      </Inline>
    );
  return (
    <>
      <GroupLabel>Sync</GroupLabel>
      <Group>
        <Row icon="cloud" title="Sync" value={value} onPress={() => router.push("/sync")} />
      </Group>
      <T variant="caption" color={c.stone} style={{ marginTop: 8 }}>
        Free and end-to-end encrypted. The server can’t read your data.
      </T>
    </>
  );
}

/** The signed-in sync account's email, for the profile card. */
export function useSyncAccountEmail(): string | null {
  return useData(getV2Status).account?.email ?? null;
}

/** Forgets the sync link before a wipe, so the device keys go with the
 * data. (The account keeps this device listed until another logs it out.) */
export async function signOutBeforeWipe() {
  if (getV2Status(db).state !== "off") await forget(syncV2).catch(() => {});
}
