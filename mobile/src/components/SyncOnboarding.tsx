// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { getProfile, setupProfile } from "../data/profile";
import { db } from "../db/client";
import { useT } from "../lib/i18n";
import { requestSync } from "../lib/syncV2";
import { useTheme } from "../lib/theme";
import { SyncAccountFlow } from "./SyncAccountFlow";
import { JoinLink } from "./SyncLink";
import { Button, NavHeader, Screen, T } from "./ui";
import { showAlert } from "../lib/alert";

/** First run on a new device, personal build: link to a device that
 * already syncs (or recover) and get the account's data, profile included,
 * before the app opens. The name and currency from the welcome step only
 * apply if the account has no profile yet. */
export function SyncOnboarding({ name, baseCurrency, onBack }: { name: string; baseCurrency: string; onBack: () => void }) {
  const { c } = useTheme();
  const t = useT();
  const [downloading, setDownloading] = useState(false);
  const [mode, setMode] = useState<"link" | "recover" | "start-over">("link");

  async function finish() {
    setDownloading(true);
    try {
      // Twice: the first run imports the handoff, the second pulls after it.
      await requestSync();
      await requestSync();
      // Creating the profile flips the root layout's guard to the app.
      if (!getProfile(db)) setupProfile(db, { name, baseCurrency }, t.defaultCategories);
    } catch (e) {
      setDownloading(false);
      showAlert("Couldn't set up", e instanceof Error ? e.message : String(e));
    }
  }

  if (downloading) {
    return (
      <Screen scroll={false} narrow={480}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16 }}>
          <ActivityIndicator color={c.text} />
          <T variant="bodySm" color={c.mute}>
            Getting your data…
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
          <JoinLink onDone={finish} onCancel={onBack} />
          <Button label="I don’t have my other devices" variant="text" onPress={() => setMode("recover")} />
        </>
      ) : (
        <SyncAccountFlow mode={mode} onDone={finish} onSwitch={(m) => setMode(m === "link" ? "link" : m === "start-over" ? "start-over" : "recover")} />
      )}
    </Screen>
  );
}
