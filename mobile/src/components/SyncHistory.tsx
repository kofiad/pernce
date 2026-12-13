// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { View } from "react-native";
import { useLayout } from "../lib/layout";
import { useTheme } from "../lib/theme";
import { Intro, WarnCard } from "./SyncParts";
import { Actions, Button, Card, IconButton, Inline, Link, Screen, T } from "./ui";

/** A device that joined with the recovery key while others stayed linked
 * has only the relay's last 30 days until one of them opens Pernce and
 * hands over the rest (#77). English only, like the other sync screens. */

/** Waiting for older history (M31b, W31b): above the status on Sync. */
export function HistoryCard() {
  const { c } = useTheme();
  return (
    <Card style={{ marginTop: 8, marginBottom: 8 }}>
      <Inline style={{ marginBottom: 12, alignItems: "flex-start" }}>
        <IconButton icon="refresh" label="Older history" />
        <View style={{ flex: 1 }}>
          <T variant="bodySm" weight="600">
            Waiting for older history
          </T>
          <T variant="caption" color={c.mute}>
            Changes from the last 30 days are here. Open Pernce on another of your devices to get the rest. Balances may be incomplete until then.
          </T>
        </View>
      </Inline>
      <View style={{ alignItems: "flex-start" }}>
        <Link small label="I no longer have that device" onPress={() => router.push("/sync-history")} />
      </View>
    </Card>
  );
}

const GONE_TITLE = "No longer have that device?";

/** The other device is gone (M31c, W31c): the only place here that offers a
 * restore, because it writes the backup's rows over newer ones. */
export function SyncHistoryScreen() {
  const { c } = useTheme();
  const { wide } = useLayout();
  const body = (
    <>
      Older history can then only come from a backup. Log the lost device out in <Link small label="Linked devices" onPress={() => router.replace("/sync-devices")} /> too, so it can’t read anything new.
    </>
  );
  return (
    <Screen sheet={wide ? GONE_TITLE : "Older history"}>
      {wide ? (
        <T variant="bodySm" color={c.mute} style={{ marginBottom: 16 }}>
          {body}
        </T>
      ) : (
        <Intro icon="info" title={GONE_TITLE}>
          {body}
        </Intro>
      )}
      <WarnCard title="Only if it’s gone for good">
        A restore puts back every entry as it was on the backup’s date, over newer changes. If the device is just switched off, keep waiting.
      </WarnCard>
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button label="Restore a backup" icon="download" onPress={() => router.replace("/data")} />
        <Button label="Keep waiting" variant="text" onPress={() => router.back()} />
      </Actions>
    </Screen>
  );
}
