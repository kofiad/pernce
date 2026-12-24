// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { db } from "../db/client";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { syncV2, timeAgo } from "../lib/syncV2";
import { useTheme } from "../lib/theme";
import { forget } from "../sync/v2/account";
import { getV2Status } from "../sync/v2/store";
import { Dot, Group, GroupLabel, Inline, Row, T } from "./ui";

/** Settings' Sync group (M23). */
export function SyncSettingsGroup() {
  const { c } = useTheme();
  const t = useT();
  const sync = useData(getV2Status);
  const failing = sync.state === "on" && sync.lastError !== null;
  const value =
    sync.state === "off" ? (
      t.sync.off
    ) : (
      <Inline gap={6}>
        <Dot color={failing ? c.negative : sync.state === "on" ? c.positive : sync.state === "keys_expired" ? c.warning : c.negative} />
        <T variant="row" color={c.stone}>
          {failing ? t.sync.couldntSync : sync.state === "on" ? timeAgo(sync.lastSyncAt, t) : sync.state === "keys_expired" || sync.state === "keys_untrusted" ? t.sync.paused : t.sync.loggedOut}
        </T>
      </Inline>
    );
  return (
    <>
      <GroupLabel>{t.sync.title}</GroupLabel>
      <Group>
        <Row icon="cloud" title={t.sync.title} value={value} onPress={() => router.push("/sync")} />
      </Group>
      <T variant="caption" color={c.stone} style={{ marginTop: 8 }}>
        {t.sync.settingsNote}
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
