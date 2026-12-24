// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { View } from "react-native";
import { useT } from "../lib/i18n";
import { useLayout } from "../lib/layout";
import { useTheme } from "../lib/theme";
import { Intro, WarnCard } from "./SyncParts";
import { Actions, Button, Card, IconButton, Inline, Link, Screen, T } from "./ui";

/** A device that joined with the recovery key while others stayed linked
 * has only the relay's last 30 days until one of them opens Pernce and
 * hands over the rest (#77). */

/** Waiting for older history (M31b, W31b): above the status on Sync. */
export function HistoryCard() {
  const { c } = useTheme();
  const h = useT().sync.history;
  return (
    <Card style={{ marginTop: 8, marginBottom: 8 }}>
      <Inline style={{ marginBottom: 12, alignItems: "flex-start" }}>
        <IconButton icon="refresh" label={h.label} />
        <View style={{ flex: 1 }}>
          <T variant="bodySm" weight="600">
            {h.waiting}
          </T>
          <T variant="caption" color={c.mute}>
            {h.waitingBody}
          </T>
        </View>
      </Inline>
      <View style={{ alignItems: "flex-start" }}>
        <Link small label={h.noLonger} onPress={() => router.push("/sync-history")} />
      </View>
    </Card>
  );
}

/** The other device is gone (M31c, W31c): the only place here that offers a
 * restore, because it writes the backup's rows over newer ones. */
export function SyncHistoryScreen() {
  const { c } = useTheme();
  const t = useT();
  const h = t.sync.history;
  const { wide } = useLayout();
  const body = (
    <>
      {h.goneBefore}
      <Link small label={t.sync.linkedDevices} onPress={() => router.replace("/sync-devices")} />
      {h.goneAfter}
    </>
  );
  return (
    <Screen sheet={wide ? h.goneTitle : h.label}>
      {wide ? (
        <T variant="bodySm" color={c.mute} style={{ marginBottom: 16 }}>
          {body}
        </T>
      ) : (
        <Intro icon="info" title={h.goneTitle}>
          {body}
        </Intro>
      )}
      <WarnCard title={h.goodTitle}>
        {h.goodBody}
      </WarnCard>
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button label={h.restore} icon="download" onPress={() => router.replace("/data")} />
        <Button label={h.wait} variant="text" onPress={() => router.back()} />
      </Actions>
    </Screen>
  );
}
