// SPDX-License-Identifier: AGPL-3.0-only
import { router, useLocalSearchParams } from "expo-router";
import { useT } from "../lib/i18n";
import { requestSync } from "../lib/syncV2";
import { SyncAccountFlow, type AccountMode } from "./SyncAccountFlow";
import { Screen } from "./ui";

/** Settings → Sync → create an account, recover, start over (docs/design
 * M27, M28, M30, M35, M37, W35), in the "Sync account" sheet. */
export function SyncAuthScreen() {
  const t = useT();
  const { mode, replaces } = useLocalSearchParams<{ mode?: AccountMode; replaces?: string }>();
  const m: AccountMode = mode === "recover" || mode === "start-over" || mode === "add" ? mode : "create";
  return (
    <Screen sheet={t.sync.account.sheet[m]}>
      <SyncAccountFlow
        mode={m}
        replaces={replaces ?? null}
        onDone={() => {
          void requestSync();
          router.back();
        }}
        onCancel={() => router.back()}
        onSwitch={(next) => router.replace(next === "link" ? "/sync-link?role=new" : `/sync-auth?mode=${next}`)}
      />
    </Screen>
  );
}
