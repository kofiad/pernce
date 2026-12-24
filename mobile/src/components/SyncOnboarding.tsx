// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { translateError } from "../i18n";
import { getProfile, setupPlaceholderProfile, setupProfile } from "../data/profile";
import { db } from "../db/client";
import { useT } from "../lib/i18n";
import { requestSync } from "../lib/syncV2";
import { getV2Status } from "../sync/v2/store";
import { useTheme } from "../lib/theme";
import { SyncAccountFlow } from "./SyncAccountFlow";
import { JoinLink } from "./SyncLink";
import { Button, NavHeader, Screen, T } from "./ui";
import { showAlert } from "../lib/alert";

/** First run on a new device: link to a device that
 * already syncs (or recover) and get the account's data, profile included,
 * before the app opens. The name and currency from the welcome step only
 * apply if the account has no profile yet. */
export function SyncOnboarding({ name, baseCurrency, onBack }: { name: string; baseCurrency: string; onBack: () => void }) {
  const { c } = useTheme();
  const t = useT();
  const [downloading, setDownloading] = useState(false);
  const [mode, setMode] = useState<"link" | "recover" | "start-over" | "add">("link");

  async function finish() {
    setDownloading(true);
    try {
      // Twice: the first run imports the handoff, the second pulls after it.
      await requestSync();
      await requestSync();
      // Creating the profile flips the root layout's guard to the app.
      // With the account's profile still to come from another device (#77),
      // a placeholder that gives way to it.
      if (!getProfile(db)) {
        if (getV2Status(db).awaitingHistory) setupPlaceholderProfile(db, { name, baseCurrency });
        else setupProfile(db, { name, baseCurrency }, t.defaultCategories);
      }
    } catch (e) {
      setDownloading(false);
      showAlert(t.sync.account.couldntSetUp, translateError(e, t));
    }
  }

  if (downloading) {
    return (
      <Screen scroll={false} narrow={480}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16 }}>
          <ActivityIndicator color={c.text} />
          <T variant="bodySm" color={c.mute}>
            {t.sync.account.gettingData}
          </T>
        </View>
      </Screen>
    );
  }
  return (
    <Screen narrow={480}>
      <NavHeader onBack={onBack} />
      {mode === "link" ? (
        <>
          <JoinLink onDone={finish} onCancel={onBack} onRecoveryKey={() => setMode("add")} />
          <Button label={t.sync.noOtherDevices} variant="text" onPress={() => setMode("recover")} />
        </>
      ) : (
        <SyncAccountFlow mode={mode} onDone={finish} onCancel={() => setMode("link")} onSwitch={(m) => setMode(m === "link" ? "link" : m === "start-over" ? "start-over" : "recover")} />
      )}
    </Screen>
  );
}
