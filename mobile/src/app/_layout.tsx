// SPDX-License-Identifier: AGPL-3.0-only
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, useFonts } from "@expo-google-fonts/inter";
import { JetBrainsMono_500Medium } from "@expo-google-fonts/jetbrains-mono";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { CrashScreen, DamagedDatabaseScreen, NotSavingScreen, UncheckedDatabaseScreen } from "../components/ErrorScreen";
import { LockGate } from "../components/LockGate";
import { NotificationPanel } from "../components/NotificationPanel";
import { SideNav } from "../components/SideNav";
import { T } from "../components/ui";
import { getAppearance } from "../data/preferences";
import { db, prepareDatabase } from "../db/client";
import { savingStopped, subscribeSaveHealth } from "../db/saveHealth";
import { DamagedDatabaseError, DatabaseInUseError, UncheckedDatabaseError } from "../db/snapshotCheck";
// Defines the background task before the first render, in every build:
// a background launch has to find it (lib/backgroundTask.ts).
import "../lib/backgroundTask";
// And the silent wake push's (#32; none on the web).
import "../lib/push";
import { useCloudBackups } from "../lib/cloudBackups";
import { useData, useProfile } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { useFocusRing, useLayout } from "../lib/layout";
import { startPwa } from "../lib/pwa";
import { SyncRuntime } from "../components/SyncRuntime";
import { applyAppearance, useTheme } from "../lib/theme";
import { useAutoRates } from "../lib/useAutoRates";
import { useRateHistory } from "../lib/useRateHistory";

/** Catches what any screen throws, including (on web) a screen whose code
 * didn't load; without it the page just goes blank. */
export { CrashScreen as ErrorBoundary };

export default function RootLayout() {
  const [state, setState] = useState<"loading" | "ready" | Error>("loading");
  // Inter and JetBrains Mono, the artboard's typefaces; a font that fails
  // to load falls back to the system font rather than blocking the app.
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    JetBrainsMono_500Medium,
  });
  const { c } = useTheme();
  const t = useT();
  const notSaving = useSyncExternalStore(subscribeSaveHealth, savingStopped, savingStopped);

  useEffect(startPwa, []);

  useEffect(() => {
    prepareDatabase().then(
      () => {
        // Before the first screen draws, so a Light/Dark choice doesn't flash.
        applyAppearance(getAppearance(db));
        setState("ready");
      },
      (e: unknown) => setState(e instanceof Error ? e : new Error(String(e))),
    );
  }, []);

  if (state instanceof DamagedDatabaseError) return <DamagedDatabaseScreen />;
  if (state instanceof UncheckedDatabaseError) return <UncheckedDatabaseScreen error={state} />;
  if (notSaving) return <NotSavingScreen />;
  if (state !== "ready" || (!fontsLoaded && !fontError)) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: c.canvas, padding: 24 }}>
        {state === "loading" || state === "ready" ? (
          <ActivityIndicator color={c.primary} />
        ) : Platform.OS === "web" && !(state instanceof DatabaseInUseError) ? (
          <View style={{ maxWidth: 480, gap: 16 }}>
            <T align="center">{t.errorScreen.noStorage}</T>
            <T variant="caption" color={c.stone} align="center">
              {state.message}
            </T>
          </View>
        ) : (
          <T align="center">Couldn&apos;t open the local database: {state.message}</T>
        )}
      </View>
    );
  }
  return <App />;
}

function App() {
  const { c } = useTheme();
  const hasProfile = !!useProfile();
  const appearance = useData(getAppearance);
  // Follows Settings → Appearance, and a wipe resetting it to System.
  useEffect(() => applyAppearance(appearance), [appearance]);
  const navTheme = c.scheme === "light" ? DefaultTheme : DarkTheme;
  const { nav, wide } = useLayout();
  useFocusRing(c.brand);
  useRateHistory();
  useAutoRates();
  useCloudBackups();
  // Wide screens draw sheets as dialogs over the page they came from
  // (Screen, W09), so that page has to stay on screen under them.
  const modal = wide
    ? ({ presentation: "transparentModal", contentStyle: { backgroundColor: "transparent" } } as const)
    : ({ presentation: "modal" } as const);

  return (
    <SafeAreaProvider>
      <ThemeProvider
        value={{
          ...navTheme,
          colors: { ...navTheme.colors, primary: c.primary, background: c.canvas, card: c.canvas, text: c.text, border: c.hairline },
        }}
      >
        <SyncRuntime />
        {/* From 768px (the web only) the rail or the sidebar replaces the tab dock. */}
        <View style={{ flex: 1, flexDirection: "row", backgroundColor: c.canvas }}>
          {hasProfile && nav !== "dock" ? <SideNav nav={nav} /> : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <LockGate>
              <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.canvas } }}>
                <Stack.Protected guard={!hasProfile}>
                  <Stack.Screen name="onboarding" />
                </Stack.Protected>
                <Stack.Protected guard={hasProfile}>
                  <Stack.Screen name="(tabs)" />
                  <Stack.Screen name="accounts/[id]" />
                  <Stack.Screen name="budgets/[categoryId]" />
                  <Stack.Screen name="account-form" options={modal} />
                  <Stack.Screen name="transaction" options={modal} />
                  <Stack.Screen name="categories" />
                  <Stack.Screen name="category-form" options={modal} />
                  <Stack.Screen name="budget-form" options={modal} />
                  <Stack.Screen name="settings" />
                  <Stack.Screen name="rates" />
                  <Stack.Screen name="data" />
                  <Stack.Screen name="backups" />
                  <Stack.Screen name="sync" />
                  <Stack.Screen name="sync-auth" options={modal} />
                  <Stack.Screen name="sync-link" options={modal} />
                  <Stack.Screen name="sync-history" options={modal} />
                  <Stack.Screen name="sync-devices" />
                </Stack.Protected>
              </Stack>
            </LockGate>
          </View>
          {hasProfile ? <NotificationPanel /> : null}
        </View>
        <StatusBar style="auto" />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
