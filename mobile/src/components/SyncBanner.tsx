// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { View } from "react-native";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { shortDate, type Messages } from "../i18n";
import { getV2Status, type V2Status } from "../sync/v2/store";
import { Button, Card, IconButton, T } from "./ui";

type Notice = { kind: "logged_out" } | { kind: "paused" } | { kind: "failing"; lastSyncAt: string | null };

/** Syncs failing for longer than this get a banner. */
const FAILING_NOTICE_MS = 24 * 60 * 60 * 1000;

/** Why Home's sync-banner shows, or null while sync is off or working. */
export function syncNotice(status: V2Status, failingSince: string | null, now = Date.now()): Notice | null {
  if (status.state === "removed" || status.state === "account_reset" || status.state === "needs_link") return { kind: "logged_out" };
  if (status.state === "keys_untrusted" || status.state === "keys_expired") return { kind: "paused" };
  if (status.state !== "on" || !status.lastError || !failingSince) return null;
  if (now - new Date(failingSince).getTime() < FAILING_NOTICE_MS) return null;
  return { kind: "failing", lastSyncAt: status.lastSyncAt };
}

function words(notice: Notice, t: Messages) {
  const b = t.syncBanner;
  switch (notice.kind) {
    case "logged_out":
      return { title: b.stopped, body: b.loggedOutBody, action: b.linkAgain };
    case "paused":
      return { title: b.paused, body: b.pausedBody, action: b.open };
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
  const notice = useData((d) => {
    const status = getV2Status(d);
    // Failing since the last good sync, or since it never worked.
    return syncNotice(status, status.lastError ? (status.lastSyncAt ?? new Date(0).toISOString()) : null);
  });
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
