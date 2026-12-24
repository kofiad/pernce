// SPDX-License-Identifier: AGPL-3.0-only
import { router, useLocalSearchParams } from "expo-router";
import { useT } from "../lib/i18n";
import { ApproveScan, JoinLink, OfferLink } from "./SyncLink";
import { Screen } from "./ui";

/** Settings → Sync → link (docs/design M29, M33, W29, W33). */
export function SyncLinkScreen() {
  const t = useT();
  const { role, replaces } = useLocalSearchParams<{ role?: string; replaces?: string }>();
  const done = () => router.back();
  if (role === "approve") {
    return (
      <Screen sheet={t.sync.linkDevice} scroll={false}>
        <ApproveScan onDone={done} onCancel={done} />
      </Screen>
    );
  }
  if (role === "offer") {
    return (
      <Screen sheet={t.sync.linkPhone}>
        <OfferLink onDone={done} onCancel={done} />
      </Screen>
    );
  }
  return (
    <Screen sheet={t.sync.linkDevice}>
      <JoinLink onDone={done} onCancel={done} onRecoveryKey={() => router.replace(replaces ? `/sync-auth?mode=add&replaces=${replaces}` : "/sync-auth?mode=add")} replaces={replaces ?? null} />
    </Screen>
  );
}
