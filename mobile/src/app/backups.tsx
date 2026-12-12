import { router } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { CloudRestore } from "../components/CloudRestore";
import { RecoveryKeyView } from "../components/RecoveryKeyView";
import { Actions, Button, Card, Group, GroupLabel, IconButton, Inline, InsetNote, NavHeader, Note, Row, Screen, T, Toggle } from "../components/ui";
import { cloudBackupStatus, cloudBackupsSetUp, type CloudBackupStatus, type FoundBackup } from "../data/cloudBackup";
import { dateTimeLabel } from "../i18n";
import { showAlert } from "../lib/alert";
import { backUpToCloud, cloudBackupsSupported, findBackupInCloud, refreshCloudStatus, setAutomaticBackups } from "../lib/cloudBackups";
import { canBackUp, newBackupRecoveryKey, type NewBackupKey } from "../lib/encryptedBackups";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";

/** How often the screen asks iCloud whether the backup has uploaded. */
const POLL_MS = 10_000;

/** M39 / M39a / M39b: automatic encrypted backups to iCloud Drive (#35).
 * iOS only for now (Google Drive is #36); the entry points are hidden
 * elsewhere. First time: M39a, making a recovery key first if there isn't
 * one (M30), then the first backup. */
export default function BackupsScreen() {
  const { c } = useTheme();
  const t = useT();
  const status = useData(cloudBackupStatus);
  const setUp = useData(cloudBackupsSetUp);
  const [newKey, setNewKey] = useState<NewBackupKey | null>(null);
  const [busy, setBusy] = useState(false);
  // M39c: a backup this device didn't write, found on turning on; restoring
  // is M40's form.
  const [existing, setExisting] = useState<{ found: FoundBackup; restoring: boolean } | null>(null);

  useEffect(() => {
    if (!cloudBackupsSupported) return;
    void refreshCloudStatus();
    const timer = setInterval(() => void refreshCloudStatus(), POLL_MS);
    return () => clearInterval(timer);
  }, []);

  const header = <NavHeader parent={{ label: t.settings.title, href: "/settings" }} title={t.backups.title} />;

  if (!cloudBackupsSupported) {
    return (
      <Screen narrow>
        {header}
        <Note icon="info">{t.backups.onlyIos}</Note>
      </Screen>
    );
  }

  /** The first backup; a failure shows on the status card (M39b), so only
   * the unexpected is alerted. */
  async function backUpNow() {
    setBusy(true);
    try {
      await backUpToCloud();
    } catch {
      // Recorded for the status card.
    } finally {
      setBusy(false);
    }
  }

  /** M39a's Turn on. A device that has never backed up checks the cloud
   * first: a backup already there would be replaced (M39c). */
  async function turnOn() {
    setBusy(true);
    let found: FoundBackup | null;
    try {
      found = await findBackupInCloud();
    } finally {
      setBusy(false);
    }
    if (found) return setExisting({ found, restoring: false });
    await replaceAndTurnOn();
  }

  async function replaceAndTurnOn() {
    setExisting(null);
    try {
      if (!(await canBackUp())) return setNewKey(newBackupRecoveryKey());
      await setAutomaticBackups(true);
      await backUpNow();
    } catch (e) {
      showAlert(t.common.somethingWentWrong, e instanceof Error ? e.message : String(e));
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
            void setAutomaticBackups(true).then(backUpNow);
          }}
        />
      </Screen>
    );
  }

  if (existing?.restoring) {
    // M40's form; restoring keeps its key and turns backups on.
    return (
      <CloudRestore
        found={existing.found}
        header={header}
        skipLabel={t.common.cancel}
        onSkip={() => setExisting(null)}
        onRestored={() => setExisting(null)}
      />
    );
  }

  if (existing) {
    // M39c.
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
          {t.backups.existingBody(dateTimeLabel(new Date(existing.found.createdAt).toISOString(), t))}
        </T>
        <InsetNote icon="info">{t.backups.existingNote}</InsetNote>
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label={t.backups.restoreIt} onPress={() => setExisting({ ...existing, restoring: true })} />
          <Button label={t.backups.replaceIt} variant="outline" onPress={() => void replaceAndTurnOn()} />
          <Button label={t.common.cancel} variant="text" onPress={() => setExisting(null)} />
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
          <Row icon="cloud" title={t.backups.iCloudDrive} value={t.backups.onThisIPhone} chevron={false} />
        </Group>
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label={t.backups.turnOn} onPress={turnOn} loading={busy} />
          <Button label={t.backups.notNow} variant="text" onPress={() => (router.canGoBack() ? router.back() : router.replace("/settings"))} />
        </Actions>
      </Screen>
    );
  }

  return (
    <Screen narrow>
      {header}
      <StatusCard status={status} busy={busy} onBackUp={backUpNow} />
      <GroupLabel>{t.backups.backup}</GroupLabel>
      <Group>
        <Row
          icon="refresh"
          title={t.backups.automatic}
          sub={t.backups.automaticBody}
          right={<Toggle value={status.on} onChange={(on) => void setAutomaticBackups(on)} label={t.backups.automatic} />}
        />
        <Row icon="cloud" title={t.backups.where} value={t.backups.iCloudDrive} chevron={false} />
        <Row icon="key" title={t.backups.protectedBy} value={t.backups.recoveryKey} chevron={false} />
      </Group>
      <Note icon="shield" style={{ marginTop: 16 }}>
        {t.backups.note}
      </Note>
      {status.on ? (
        <Note icon="info" style={{ marginTop: 8 }}>
          {t.backups.deviceBackupNote}
        </Note>
      ) : null}
    </Screen>
  );
}

/** The status card: backed up (M39), waiting to upload, or couldn't back
 * up with the reason and the last good backup (M39b). */
function StatusCard({ status, busy, onBackUp }: { status: CloudBackupStatus; busy: boolean; onBackUp: () => void }) {
  const { c } = useTheme();
  const t = useT();
  const { error, waiting, goodAt } = status;
  const title = busy ? t.backups.backingUp : error ? t.backups.couldnt : waiting ? t.backups.waiting : goodAt ? t.backups.backedUp : t.backups.noneYet;
  const body = error
    ? (t.backups.errors[error.kind] ?? t.backups.errors.other)
    : waiting
      ? t.backups.waitingBody
      : goodAt
        ? t.backups.when(dateTimeLabel(goodAt, t), t.backups.iCloudDrive)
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
      <Button label={error ? t.backups.tryAgain : t.backups.backUpNow} icon={error ? "refresh" : "upload"} loading={busy} onPress={onBackUp} />
      {lastGood ? (
        <T variant="caption" color={c.stone} style={{ marginTop: 12 }}>
          {t.backups.lastGood(dateTimeLabel(lastGood, t))}
        </T>
      ) : null}
    </Card>
  );
}
