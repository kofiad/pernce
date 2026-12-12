// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { CloudRestore } from "../components/CloudRestore";
import { RecoveryKeyView } from "../components/RecoveryKeyView";
import { Actions, Button, Card, ErrorCard, Group, GroupLabel, IconButton, Inline, InsetNote, NavHeader, Note, Row, Screen, T, Toggle } from "../components/ui";
import { cloudBackupStatus, cloudBackupsSetUp, type CloudBackupStatus, type FoundBackup } from "../data/cloudBackup";
import { dateTimeLabel } from "../i18n";
import { showAlert } from "../lib/alert";
import {
  backUpToCloud,
  cloudBackupsSupported,
  cloudProvider,
  existingBackupForTurnOn,
  refreshCloudStatus,
  setAutomaticBackups,
  signInForBackups,
  switchGoogleAccount,
  clearExistingOffer,
  existingOfferNow,
} from "../lib/cloudBackups";
import { backupPasskey, canBackUp, newBackupRecoveryKey, passkeysAvailable, turnOffPasskey, turnOnPasskey, type NewBackupKey } from "../lib/encryptedBackups";
import { isSignInCancelled } from "../lib/googleAuthShared";
import { useData } from "../lib/hooks";
import { isPasskeyCancelled } from "../lib/passkeysShared";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";

/** How often the screen asks iCloud whether the backup has uploaded. */
const POLL_MS = 10_000;

/** M39 / M39a / M39b / M39c / M39h: automatic encrypted backups to iCloud Drive on
 * iOS (#35) and Google Drive on Android and the web (#36). Where neither is
 * available (a build without Google's client ID) the entry points are
 * hidden elsewhere. First time: M39a, making a recovery key first if there
 * isn't one (M30), then the passkey if asked for (#37), then the first
 * backup, which signs in to Google for Drive. "Protected by": the recovery
 * key, always on, and a passkey toggle (M39e, M39f) where passkeys can
 * protect backups; elsewhere no passkey control at all (M39g). */
export default function BackupsScreen() {
  const { c } = useTheme();
  const t = useT();
  const status = useData(cloudBackupStatus);
  const setUp = useData(cloudBackupsSetUp);
  const [newKey, setNewKey] = useState<NewBackupKey | null>(null);
  const [busy, setBusy] = useState(false);
  const passkeyOn = useData(() => backupPasskey() !== null);
  const [passkeyOk, setPasskeyOk] = useState(false);
  const [wantPasskey, setWantPasskey] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void passkeysAvailable().then((ok) => live && setPasskeyOk(ok));
    return () => {
      live = false;
    };
  }, []);
  // M39h: a backup this device didn't write, found on turning on; restoring
  // is M40's form.
  const [existing, setExisting] = useState<{ found: FoundBackup; restoring: boolean } | null>(null);
  /** M39h was asked (or nothing was there) for this turn-on. */
  const checked = useRef(false);
  // Back from Google's sign-in on the web with a backup already in Drive.
  const offer = useData(existingOfferNow);
  const shown = existing ?? (offer ? { found: offer, restoring: false } : null);

  useEffect(() => {
    if (cloudProvider !== "icloud") return;
    void refreshCloudStatus();
    const timer = setInterval(() => void refreshCloudStatus(), POLL_MS);
    return () => clearInterval(timer);
  }, []);

  const header = <NavHeader parent={{ label: t.settings.title, href: "/settings" }} title={t.backups.title} />;
  const drive = cloudProvider === "gdrive";
  const where = drive ? t.backups.googleDrive : t.backups.iCloudDrive;
  // The phone's own backup: iOS leaves the data out while backups are on,
  // Android always (plugins/withBackupRules.js); a browser has none.
  const deviceNote =
    cloudProvider === "icloud" ? (status.on ? t.backups.deviceBackupNote : null) : Platform.OS === "android" ? t.backups.deviceBackupNoteAndroid : t.backups.webNote;

  if (!cloudBackupsSupported) {
    return (
      <Screen narrow>
        {header}
        <Note icon="info">{t.backups.notAvailable}</Note>
      </Screen>
    );
  }

  /** A backup from a button: may sign in to Google. A failure shows on the
   * status card (M39b), so only the unexpected is alerted. True unless the
   * person closed the sign-in. */
  async function backUpNow(): Promise<boolean> {
    setBusy(true);
    try {
      await backUpToCloud({ signIn: "backup" });
    } catch (e) {
      // Anything else is recorded for the status card.
      if (isSignInCancelled(e)) return false;
    } finally {
      setBusy(false);
    }
    return true;
  }

  /** Turning on: Google's sign-in first, so closing it leaves backups off
   * and the screen on M39a; then on, and the first backup. */
  async function firstBackup() {
    setBusy(true);
    try {
      if (!(await signInForBackups())) return;
    } finally {
      setBusy(false);
    }
    // Google Drive can only be looked in once signed in (M39h).
    if (drive && !(await noBackupInTheWay())) return;
    await setAutomaticBackups(true);
    await backUpNow();
  }

  /** Adds the passkey (M39e). Closing the system sheet just leaves it off;
   * any other failure shows M39f's card. True when it was added. */
  async function addPasskey(): Promise<boolean> {
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      await turnOnPasskey();
      return true;
    } catch (e) {
      if (!isPasskeyCancelled(e)) setPasskeyError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function setPasskey(on: boolean) {
    if (passkeyBusy) return;
    if (on) {
      if (await addPasskey()) void backUpNow();
    } else {
      setPasskeyError(null);
      turnOffPasskey();
    }
  }

  /** M39a after the recovery key: the passkey when asked for (a failure
   * leaves backups on with the recovery key), then the first backup. */
  async function setUpAndBackUp() {
    if (wantPasskey && passkeyOk) await addPasskey();
    await firstBackup();
  }

  /** M39h: true to go on, false when a backup already in the cloud is
   * shown first. Asked once per turn-on. */
  async function noBackupInTheWay(): Promise<boolean> {
    if (checked.current) return true;
    setBusy(true);
    let found: FoundBackup | null;
    try {
      found = await existingBackupForTurnOn();
    } finally {
      setBusy(false);
    }
    checked.current = true;
    if (!found) return true;
    setExisting({ found, restoring: false });
    return false;
  }

  /** M39a's Turn on. A device that has never backed up checks the cloud
   * first: a backup already there would be replaced (M39h). iCloud is
   * looked in now; Google Drive after its sign-in (firstBackup). */
  async function turnOn() {
    checked.current = false;
    if (!drive && !(await noBackupInTheWay())) return;
    await replaceAndTurnOn();
  }

  async function replaceAndTurnOn() {
    setExisting(null);
    try {
      if (!(await canBackUp())) return setNewKey(newBackupRecoveryKey());
      await setUpAndBackUp();
    } catch (e) {
      showAlert(t.common.somethingWentWrong, e instanceof Error ? e.message : String(e));
    }
  }

  async function switchAccount() {
    setBusy(true);
    try {
      await switchGoogleAccount();
    } catch {
      // A closed chooser leaves no account; anything else is on the status card.
    } finally {
      setBusy(false);
    }
  }

  if (newKey) {
    return (
      <Screen narrow>
        {header}
        <RecoveryKeyView
          recoveryKey={newKey.text}
          onDone={() => {
            newKey.keep();
            setNewKey(null);
            void setUpAndBackUp().catch((e: unknown) => showAlert(t.common.somethingWentWrong, e instanceof Error ? e.message : String(e)));
          }}
        />
      </Screen>
    );
  }

  if (shown?.restoring) {
    // M40's form; restoring keeps its key and turns backups on.
    return (
      <CloudRestore
        found={shown.found}
        header={header}
        skipLabel={t.common.cancel}
        onSkip={() => setExisting(null)}
        onRestored={() => setExisting(null)}
      />
    );
  }

  if (shown) {
    // M39h.
    return (
      <Screen narrow>
        {header}
        <View style={{ marginTop: 8, marginBottom: 20 }}>
          <IconButton icon="alert" label={t.backups.existingTitle} px={64} iconVariant="l" iconColor={c.warning} />
        </View>
        <T variant="title" style={{ marginBottom: 8 }}>
          {t.backups.existingTitle}
        </T>
        <T variant="bodySm" color={c.mute} style={{ marginBottom: 24 }}>
          {t.backups.existingBody(dateTimeLabel(new Date(shown.found.createdAt).toISOString(), t), where)}
        </T>
        <InsetNote icon="info">{t.backups.existingNote}</InsetNote>
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={t.backups.restoreIt}
            onPress={() => {
              setExisting({ found: shown.found, restoring: true });
              clearExistingOffer();
            }}
          />
          <Button
            label={t.backups.replaceIt}
            variant="outline"
            onPress={() => {
              checked.current = true;
              clearExistingOffer();
              void replaceAndTurnOn();
            }}
          />
          <Button
            label={t.common.cancel}
            variant="text"
            onPress={() => {
              setExisting(null);
              clearExistingOffer();
            }}
          />
        </Actions>
      </Screen>
    );
  }

  if (!setUp) {
    // M39a.
    return (
      <Screen narrow>
        <NavHeader parent={{ label: t.settings.title, href: "/settings" }} />
        <View style={{ marginTop: 8, marginBottom: 20 }}>
          <IconButton icon="cloud" label={t.backups.title} px={64} iconVariant="l" />
        </View>
        <T variant="title" style={{ marginBottom: 8 }}>
          {t.backups.setupTitle}
        </T>
        <T variant="bodySm" color={c.mute} style={{ marginBottom: 24 }}>
          {t.backups.setupBody}
        </T>
        <GroupLabel first>{t.backups.backUpTo}</GroupLabel>
        <Group>
          {drive ? (
            <Row icon="cloud" title={t.backups.googleDrive} value={t.backups.withGoogle} chevron={false} />
          ) : (
            <Row icon="cloud" title={t.backups.iCloudDrive} value={t.backups.onThisIPhone} chevron={false} />
          )}
        </Group>
        {passkeyOk ? (
          <Group style={{ marginTop: 16 }}>
            <Row
              title={t.backups.alsoPasskey}
              sub={t.backups.alsoPasskeyBody}
              right={<Toggle value={wantPasskey} onChange={setWantPasskey} label={t.backups.alsoPasskey} />}
            />
          </Group>
        ) : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label={t.backups.turnOn} onPress={turnOn} loading={busy || passkeyBusy} />
          <Button label={t.backups.notNow} variant="text" onPress={() => (router.canGoBack() ? router.back() : router.replace("/settings"))} />
        </Actions>
      </Screen>
    );
  }

  return (
    <Screen narrow>
      {header}
      <StatusCard status={status} busy={busy} onBackUp={() => void backUpNow()} />
      <GroupLabel>{t.backups.backup}</GroupLabel>
      <Group>
        <Row
          icon="refresh"
          title={t.backups.automatic}
          sub={t.backups.automaticBody}
          right={<Toggle value={status.on} onChange={(on) => void setAutomaticBackups(on)} label={t.backups.automatic} />}
        />
        <Row icon="cloud" title={t.backups.where} value={where} chevron={false} />
        {drive ? <Row icon="user" title={t.backups.account} value={status.account ?? "—"} chevron={false} /> : null}
        {drive ? <Row icon="swap" title={t.backups.switchAccount} onPress={busy ? undefined : () => void switchAccount()} /> : null}
      </Group>
      <GroupLabel>{t.backups.protectedBy}</GroupLabel>
      <Group>
        <Row icon="key" title={t.backups.recoveryKey} value={t.backups.alwaysOn} chevron={false} />
        {passkeyOk ? (
          <Row
            title={t.backups.passkey}
            sub={Platform.OS === "ios" ? t.backups.passkeyBodyIos : t.backups.passkeyBody}
            right={<Toggle value={passkeyOn} onChange={(on) => void setPasskey(on)} label={t.backups.passkey} />}
          />
        ) : null}
      </Group>
      {passkeyError ? (
        <ErrorCard title={t.backups.passkeyFailed} style={{ marginTop: 16 }}>
          {passkeyError}
        </ErrorCard>
      ) : null}
      <Note icon="shield" style={{ marginTop: 16 }}>
        {passkeyOn ? t.backups.passkeyNote : t.backups.note}
      </Note>
      {deviceNote ? (
        <Note icon="info" style={{ marginTop: 8 }}>
          {deviceNote}
        </Note>
      ) : null}
    </Screen>
  );
}

/** The status card: backed up (M39), waiting to upload (iCloud), or
 * couldn't back up with the reason and the last good backup (M39b). Signed
 * out of Google, the button signs in. */
function StatusCard({ status, busy, onBackUp }: { status: CloudBackupStatus; busy: boolean; onBackUp: () => void }) {
  const { c } = useTheme();
  const t = useT();
  const { error, waiting, goodAt } = status;
  const drive = cloudProvider === "gdrive";
  const errors = drive ? t.backups.driveErrors : t.backups.errors;
  const signIn = drive && error?.kind === "signed_out";
  const title = busy ? t.backups.backingUp : error ? t.backups.couldnt : waiting ? t.backups.waiting : goodAt ? t.backups.backedUp : t.backups.noneYet;
  const body = error
    ? signIn && Platform.OS === "web"
      ? t.backups.signedOutWeb
      : (errors[error.kind] ?? errors.other)
    : waiting
      ? t.backups.waitingBody
      : goodAt
        ? t.backups.when(dateTimeLabel(goodAt, t), drive ? t.backups.googleDrive : t.backups.iCloudDrive)
        : null;
  const lastGood = error || waiting ? goodAt : null;
  return (
    <Card style={{ marginTop: 8, marginBottom: 8 }}>
      <Inline style={{ marginBottom: 16, alignItems: "flex-start" }}>
        {error ? (
          <IconButton icon="alert" label={title} iconColor={c.warning} variant="ghost" />
        ) : (
          <IconButton icon={goodAt && !waiting ? "check" : "cloud"} label={title} variant={goodAt && !waiting ? "selected" : "soft"} />
        )}
        <View style={{ flex: 1 }}>
          <T variant="bodyBold">{title}</T>
          {body ? (
            <T variant="caption" color={c.mute}>
              {body}
            </T>
          ) : null}
        </View>
      </Inline>
      <Button
        label={signIn ? t.backups.signIn : error ? t.backups.tryAgain : t.backups.backUpNow}
        icon={signIn ? "user" : error ? "refresh" : "upload"}
        loading={busy}
        onPress={onBackUp}
      />
      {lastGood ? (
        <T variant="caption" color={c.stone} style={{ marginTop: 12 }}>
          {t.backups.lastGood(dateTimeLabel(lastGood, t))}
        </T>
      ) : null}
    </Card>
  );
}
