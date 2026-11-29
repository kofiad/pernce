import { router } from "expo-router";
import { View } from "react-native";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { shortDate, type Messages } from "../i18n";
import { getSyncStatus, syncNotice, type SyncNotice } from "../sync/state";
import { Button, Card, IconButton, T } from "./ui";

function words(notice: SyncNotice, t: Messages) {
  const b = t.syncBanner;
  switch (notice.kind) {
    case "signed_out":
      return { title: b.stopped, body: b.signedOutBody, action: b.signIn };
    case "needs_key":
      return { title: b.stopped, body: b.needsKeyBody, action: b.unlock };
    case "failing":
      return {
        title: b.failing,
        body: b.failingBody(notice.lastSyncAt ? shortDate(new Date(notice.lastSyncAt), t) : null),
        action: b.details,
      };
  }
}

/** sync-banner (docs/design M05a/M05b): at the top of Home while sync has
 * stopped on this device. Not dismissible; it goes once sync works. The
 * card and its button both open Sync, which shows how to fix it. */
export function SyncBanner() {
  const { c } = useTheme();
  const t = useT();
  const notice = useData((d) => syncNotice(getSyncStatus(d)));
  if (!notice) return null;
  const { title, body, action } = words(notice, t);
  const open = () => router.push("/sync");
  return (
    <Card onPress={open} style={{ padding: 16, marginBottom: 24, flexDirection: "row", alignItems: "center", gap: 12 }}>
      <IconButton icon="alert" size="sm" iconColor={c.warning} label={title} />
      <View style={{ flex: 1 }}>
        <T variant="bodySm" weight="600">
          {title}
        </T>
        <T variant="caption" color={c.mute}>
          {body}
        </T>
      </View>
      <Button label={action} small onPress={open} />
    </Card>
  );
}
