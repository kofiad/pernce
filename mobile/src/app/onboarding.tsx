import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { CloudRestore, LookingForBackup, RelinkOffer, useFoundBackup } from "../components/CloudRestore";
import { Icon } from "../components/Icon";
import { ChoiceSheet, CurrencyPicker } from "../components/inputs";
import { Actions, Between, BrandMark, Button, Field, FieldMessage, Group, IconButton, ListRow, Logo, NavHeader, Note, Row, Screen, T, Toggle } from "../components/ui";
import type { FoundBackup } from "../data/cloudBackup";
import type { BackupProfile } from "../data/encryptedBackup";
import { setupProfile, setupRestoredProfile } from "../data/profile";
import { db } from "../db/client";
import { translateError } from "../i18n";
import { cloudProvider, findBackupInDrive } from "../lib/cloudBackups";
import { googleReturn } from "../lib/googleAuth";
import { isSignInCancelled } from "../lib/googleAuthShared";
import { useT } from "../lib/i18n";
import { useLayout } from "../lib/layout";
import { LOCK_AFTER, authenticate, canUseLock, lockAfterLabel, setLockAfter, setLockEnabled } from "../lib/lock";
import { syncApp, syncEnabled } from "../lib/syncFeature";
import { FONT, useTheme } from "../lib/theme";
import { showAlert } from "../lib/alert";

/** M01 / M02 First run: name and base currency, then the optional app
 * lock step. Everything stays on this phone; no network or account.
 *
 * The artboard's sync choices are left out until sync ships
 * (docs/mobile-scope.md §9), except "Link with another device" in the personal build
 * (lib/syncFeature.ts), for setting up a new phone from the cloud copy. */
export default function Onboarding() {
  const { c } = useTheme();
  const t = useT();
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [lock, setLock] = useState(false);
  const [lockAfter, setLockAfterMs] = useState(60_000);
  const [lockAfterOpen, setLockAfterOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<"welcome" | "lock" | "sync" | "relink">("welcome");
  const { nav, wide } = useLayout();
  // M40: on iPhone, a backup in iCloud is offered before setup. Google
  // Drive needs a sign-in first, so Android and the web have a button (M40a).
  const iCloudFound = useFoundBackup(cloudProvider === "icloud");
  const [driveFound, setDriveFound] = useState<FoundBackup | null>(null);
  const [lookingInDrive, setLookingInDrive] = useState(false);
  const found = driveFound ?? iCloudFound;
  const [skippedRestore, setSkippedRestore] = useState(false);
  const [restoredProfile, setRestoredProfile] = useState<BackupProfile | null>(null);

  /** Opens the app with the restored data, named and in the currency the
   * backup had (else what the welcome form holds). */
  function finishRestore(profile: BackupProfile | null) {
    try {
      if (profile) setupRestoredProfile(db, profile, t.defaultCategories);
      else setupProfile(db, { name, baseCurrency: currency }, t.defaultCategories);
    } catch (e) {
      showAlert(t.onboarding.couldntSetUp, translateError(e, t));
    }
  }

  /** M40a: sign in to Google, then offer the backup found in Drive (M40). */
  async function restoreFromDrive() {
    setLookingInDrive(true);
    try {
      const { backup, account } = await findBackupInDrive();
      if (backup) {
        setSkippedRestore(false);
        setDriveFound(backup);
      } else {
        showAlert(t.backups.noBackupInDrive, t.backups.noBackupInDriveBody(account ?? t.backups.thisAccount));
      }
    } catch (e) {
      if (!isSignInCancelled(e)) showAlert(t.common.somethingWentWrong, e instanceof Error ? e.message : String(e));
    } finally {
      setLookingInDrive(false);
    }
  }

  // The web leaves for Google's sign-in and comes back here: carry on.
  useEffect(() => {
    void googleReturn().then((back) => {
      if (back?.resume === "restore" && back.ok) void restoreFromDrive();
    });
    // Once, on the load that came back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggleLock(next: boolean) {
    if (!next) return setLock(false);
    if (!(await canUseLock())) {
      showAlert(t.lock.noPasscode, t.onboarding.noPasscodeBody);
      return;
    }
    if (await authenticate(t, t.lock.confirmOn)) setLock(true);
  }

  function finishLock(enabled: boolean) {
    setLockEnabled(db, enabled);
    if (enabled) setLockAfter(db, lockAfter);
    setBusy(true);
    try {
      // Creating the profile flips the root layout's guard to the app.
      setupProfile(db, { name, baseCurrency: currency }, t.defaultCategories);
    } catch (e) {
      setBusy(false);
      showAlert(t.onboarding.couldntSetUp, translateError(e, t));
    }
  }

  if (step === "sync" && syncEnabled) {
    const { SyncOnboarding } = syncApp();
    // After a restore, the profile comes from the backup and Back returns to the offer.
    return restoredProfile ? (
      <SyncOnboarding name={restoredProfile.name} baseCurrency={restoredProfile.baseCurrency} onBack={() => setStep("relink")} />
    ) : (
      <SyncOnboarding name={name} baseCurrency={currency} onBack={() => setStep("welcome")} />
    );
  }

  if (step === "relink") {
    return <RelinkOffer onLink={() => setStep("sync")} onSkip={() => finishRestore(restoredProfile)} />;
  }

  if (found === undefined) return <LookingForBackup />;
  if (found && !skippedRestore && step === "welcome") {
    return (
      <CloudRestore
        found={found}
        onSkip={() => setSkippedRestore(true)}
        onRestored={({ profile, synced }) => {
          if (synced && syncEnabled) {
            setRestoredProfile(profile);
            setStep("relink");
          } else {
            finishRestore(profile);
          }
        }}
      />
    );
  }

  if (step === "lock") {
    return (
      <Screen>
        <NavHeader
          onBack={() => setStep("welcome")}
          right={
            <T variant="caption" color={c.stone}>
              {t.onboarding.stepOf}
            </T>
          }
        />
        <View style={{ marginTop: 24 }}>
          <IconButton icon="face" label={t.onboarding.appLock} px={72} iconVariant="xl" />
        </View>
        <T variant="title" style={{ marginTop: 28, marginBottom: 12 }}>
          {t.onboarding.appLock}
        </T>
        <T variant="body" color={c.mute} style={{ marginBottom: 28 }}>
          {t.onboarding.appLockBody}
        </T>
        <Group>
          <Row left={<Icon name="lock" color={c.text} variant="s" />} title={t.onboarding.requireFaceId} right={<Toggle value={lock} onChange={toggleLock} label={t.onboarding.requireFaceId} />} />
          <Row left={<Icon name="refresh" color={c.text} variant="s" />} title={t.lock.lockAfter} value={lockAfterLabel(lockAfter, t)} onPress={() => setLockAfterOpen(true)} />
        </Group>
        <Note icon="info" style={{ marginTop: 16 }}>
          {t.onboarding.changeLater}
        </Note>
        <Actions style={{ paddingTop: 24 }}>
          <Button label={t.common.continue} onPress={() => finishLock(lock)} loading={busy} />
          <Button label={t.onboarding.notNow} variant="text" onPress={() => finishLock(false)} />
        </Actions>
        <ChoiceSheet visible={lockAfterOpen} title={t.lock.lockAfter} onClose={() => setLockAfterOpen(false)}>
          {LOCK_AFTER.map((ms, i) => (
            <ListRow
              key={ms}
              title={lockAfterLabel(ms, t)}
              right={ms === lockAfter ? <Icon name="check" color={c.text} /> : null}
              onPress={() => {
                setLockAfterMs(ms);
                setLockAfterOpen(false);
              }}
              last={i === LOCK_AFTER.length - 1}
            />
          ))}
        </ChoiceSheet>
      </Screen>
    );
  }

  const intro = Platform.OS === "web" ? t.onboarding.introWeb : t.onboarding.intro;
  const form = (
    <>
      <Field label={t.onboarding.nameOptional} value={name} onChangeText={setName} placeholder={t.onboarding.namePlaceholder} autoCapitalize="words" />
      <CurrencyPicker label={t.onboarding.baseCurrency} long value={currency} onChange={setCurrency} />
      <View style={{ marginTop: -20, marginBottom: wide ? 32 : 24 }}>
        <FieldMessage hint={t.onboarding.baseCurrencyHint} />
      </View>
      <Actions inline={nav === "side"}>
        {/* No app lock on web (no Face ID or passcode in a browser). */}
        <Button label={t.onboarding.getStarted} onPress={() => (Platform.OS === "web" ? finishLock(false) : setStep("lock"))} />
        {syncEnabled ? <Button label="Link with another device" variant="text" onPress={() => setStep("sync")} /> : null}
        {cloudProvider === "gdrive" ? (
          <Button label={t.backups.restoreFromDrive} variant="text" icon="cloud" loading={lookingInDrive} onPress={() => void restoreFromDrive()} />
        ) : null}
      </Actions>
    </>
  );

  if (nav === "side") {
    // W14: the headline on an inset band beside the form.
    return (
      <View style={[s.split, { backgroundColor: c.canvas }]}>
        <View style={[s.band, { backgroundColor: c.inset }]}>
          <View style={s.brand}>
            <BrandMark size={32} />
            <T variant="heading" weight="600">
              Pernce
            </T>
          </View>
          <View>
            <Text style={[s.headline, { color: c.text }]}>{t.onboarding.headline}</Text>
            <T variant="bodyLg" color={c.mute} style={{ maxWidth: 480 }}>
              {intro}
            </T>
          </View>
          <View />
        </View>
        <View style={s.formSide}>
          <View style={{ width: 400, maxWidth: "100%" }}>{form}</View>
        </View>
      </View>
    );
  }

  return (
    <Screen narrow={480}>
      <Between style={{ marginTop: 24 }}>
        <Logo />
        {/* Phones have a second step (app lock); the web goes straight in. */}
        {Platform.OS === "web" ? null : (
          <T variant="caption" color={c.stone}>
            {t.onboarding.stepOneOf}
          </T>
        )}
      </Between>
      <T variant="displayLg" style={{ marginTop: 32, marginBottom: 12, lineHeight: 50 }}>
        {t.onboarding.headline}
      </T>
      <T variant="bodyLg" color={c.mute} style={{ marginBottom: 32 }}>
        {intro}
      </T>
      {form}
    </Screen>
  );
}

const s = StyleSheet.create({
  split: { flex: 1, flexDirection: "row" },
  band: { flex: 1, padding: 64, justifyContent: "space-between" },
  brand: { flexDirection: "row", alignItems: "center", gap: 10 },
  /** display-xl: 80 / 1.0 / −0.8 */
  headline: { fontFamily: FONT["500"], fontSize: 80, lineHeight: 80, letterSpacing: -0.8, marginBottom: 24 },
  formSide: { flex: 1, alignItems: "center", justifyContent: "center", padding: 64 },
});
