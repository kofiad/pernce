// SPDX-License-Identifier: AGPL-3.0-only
import type { ErrorBoundaryProps } from "expo-router";
import { useState, type ReactNode } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { downloadSavedCopies, startFresh } from "../db/recovery";
import { showAlert } from "../lib/alert";
import { useT } from "../lib/i18n";
import { GUTTER, useTheme } from "../lib/theme";
import { Button, IconButton, T } from "./ui";

/** error-screen (docs/design M03a-M03d): replaces the whole app when it
 * can't go on. It can show before the database opens or after it fails, so
 * nothing here may read it. */
function ErrorScreen({ title, body, detail, children }: { title: string; body: string; detail?: string; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <SafeAreaProvider>
      <SafeAreaView style={[styles.flex, { backgroundColor: c.canvas }]}>
        <ScrollView contentContainerStyle={styles.page}>
          <View style={styles.center}>
            <IconButton icon="alert" px={72} iconVariant="xl" iconColor={c.warning} label={title} />
            <T variant="headingMd" align="center" style={{ marginTop: 16 }}>
              {title}
            </T>
            <T variant="bodySm" color={c.mute} align="center">
              {body}
            </T>
            {detail ? (
              <T variant="caption" color={c.stone} align="center">
                {detail}
              </T>
            ) : null}
          </View>
          <View style={{ gap: 12 }}>{children}</View>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

/** M03a: a screen threw, or (on web) its code didn't load, e.g. because a
 * new version was released since the page was opened. A reload fixes that,
 * and starts a fresh database worker; phones try the screen again. */
export function CrashScreen({ error, retry }: ErrorBoundaryProps) {
  const t = useT();
  const web = Platform.OS === "web";
  return (
    <ErrorScreen title={t.errorScreen.crashed} body={t.errorScreen.crashedBody} detail={error.message}>
      <Button
        label={web ? t.errorScreen.reload : t.errorScreen.tryAgain}
        icon="refresh"
        onPress={() => (web ? window.location.reload() : void retry())}
      />
    </ErrorScreen>
  );
}

/** M03b, web only: the database in memory is damaged, so saving stopped. */
export function NotSavingScreen() {
  const t = useT();
  return (
    <ErrorScreen title={t.errorScreen.notSaving} body={t.errorScreen.notSavingBody}>
      <Button label={t.errorScreen.reload} icon="refresh" onPress={() => window.location.reload()} />
    </ErrorScreen>
  );
}

/** Runs an action, and says if it failed. */
function useAttempt() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const attempt = (action: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      showAlert(t.common.somethingWentWrong, e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, attempt };
}

/** M03c, web only: no saved copy is usable. Nothing is overwritten. */
export function DamagedDatabaseScreen() {
  const t = useT();
  const { busy, attempt } = useAttempt();
  return (
    <ErrorScreen title={t.errorScreen.damaged} body={t.errorScreen.damagedBody} detail={t.errorScreen.damagedNote}>
      <Button label={t.errorScreen.startFresh} disabled={busy} onPress={attempt(startFresh)} />
      <Button label={t.errorScreen.downloadCopy} variant="outline" disabled={busy} onPress={attempt(() => downloadSavedCopies("pernce-damaged"))} />
    </ErrorScreen>
  );
}

/** M03d, web only: the saved copy couldn't be checked, so it may be fine.
 * No "Start fresh" here; the download is for when reloading doesn't help. */
export function UncheckedDatabaseScreen({ error }: { error: Error }) {
  const t = useT();
  const { busy, attempt } = useAttempt();
  return (
    <ErrorScreen title={t.errorScreen.unchecked} body={t.errorScreen.uncheckedBody} detail={error.message}>
      <Button label={t.errorScreen.reload} icon="refresh" disabled={busy} onPress={() => window.location.reload()} />
      <Button label={t.errorScreen.downloadSaved} variant="outline" disabled={busy} onPress={attempt(() => downloadSavedCopies("pernce-copy"))} />
    </ErrorScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { flexGrow: 1, width: "100%", maxWidth: 480, alignSelf: "center", paddingHorizontal: GUTTER, paddingTop: 8, paddingBottom: 40 },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 16, paddingBottom: 32 },
});
