import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { FoundBackup } from "../data/cloudBackup";
import type { BackupProfile } from "../data/encryptedBackup";
import { dateTimeLabel } from "../i18n";
import { cloudProvider, findBackupInCloud, restoreFromCloud } from "../lib/cloudBackups";
import { useT } from "../lib/i18n";
import { syncEnabled } from "../lib/syncFeature";
import { useTheme } from "../lib/theme";
import { Actions, Button, ErrorCard, Field, IconButton, InsetNote, Screen, T } from "./ui";

/** How long a fresh install waits for iCloud to say whether a backup is
 * there before showing the welcome screen anyway. */
const LOOK_MS = 8_000;

/** A backup in iCloud on a fresh install (M40): undefined while looking,
 * then the backup or null. Looks once. Google Drive can't be looked in
 * before a sign-in, so there the welcome screen has a button (M40a). */
export function useFoundBackup(enabled: boolean): FoundBackup | null | undefined {
  const [found, setFound] = useState<FoundBackup | null | undefined>(enabled ? undefined : null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LOOK_MS);
    });
    void Promise.race([findBackupInCloud(), timeout]).then((f) => {
      clearTimeout(timer);
      if (live) setFound(f);
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled]);
  return found;
}

export function LookingForBackup() {
  const { c } = useTheme();
  const t = useT();
  return (
    <Screen scroll={false} narrow={480}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16 }}>
        <ActivityIndicator color={c.text} />
        <T variant="bodySm" color={c.mute}>
          {t.backups.looking}
        </T>
      </View>
    </Screen>
  );
}

/** M40: restore the backup found in iCloud or Google Drive before the app
 * is set up. The data is imported here; the profile is set up by the caller
 * once it has offered to link sync, which opens the app. */
export function CloudRestore({
  found,
  onSkip,
  onRestored,
  header,
  skipLabel,
}: {
  found: FoundBackup;
  onSkip: () => void;
  onRestored: (restored: { profile: BackupProfile | null; synced: boolean }) => void;
  /** The Backups screen's header (M39h); none on a fresh install. */
  header?: ReactNode;
  /** "Start fresh" on a fresh install. */
  skipLabel?: string;
}) {
  const { c } = useTheme();
  const t = useT();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function restore() {
    setBusy(true);
    setError(null);
    try {
      const restored = await restoreFromCloud(found, key);
      onRestored({ profile: restored.profile, synced: restored.syncMeta !== null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Screen narrow={480}>
      {header}
      <View style={{ marginTop: header ? 8 : 32, marginBottom: 20 }}>
        <IconButton icon="cloud" label={t.backups.restoreTitle} px={64} iconVariant="l" />
      </View>
      <T variant="title" style={{ marginBottom: 8 }}>
        {t.backups.restoreTitle}
      </T>
      <T variant="bodySm" color={c.mute} style={{ marginBottom: 24 }}>
        {t.backups.restoreFound(dateTimeLabel(new Date(found.createdAt).toISOString(), t), cloudProvider === "gdrive" ? t.backups.googleDrive : t.backups.iCloudDrive)}
      </T>
      <Field label={t.data.recoveryKeyLabel} value={key} onChangeText={setKey} lead="key" autoCapitalize="characters" autoCorrect={false} />
      {syncEnabled ? <InsetNote icon="info">{t.backups.restoreSyncNote}</InsetNote> : null}
      {error ? (
        <ErrorCard title={t.common.somethingWentWrong} style={{ marginTop: 16 }}>
          {error}
        </ErrorCard>
      ) : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button label={busy ? t.backups.restoring : t.backups.restore} loading={busy} disabled={key.replace(/[\s-]/g, "").length < 52} onPress={restore} />
        <Button label={skipLabel ?? t.backups.startFresh} variant="text" onPress={onSkip} />
      </Actions>
    </Screen>
  );
}

/** After a restore whose backup records a sync account (personal build):
 * link this device again, or go on without and see what that costs. */
export function RelinkOffer({ onLink, onSkip }: { onLink: () => void; onSkip: () => void }) {
  const { c } = useTheme();
  const t = useT();
  return (
    <Screen narrow={480}>
      <View style={{ marginTop: 32, marginBottom: 20 }}>
        <IconButton icon="qr" label={t.backups.linkTitle} px={64} iconVariant="l" />
      </View>
      <T variant="title" style={{ marginBottom: 8 }}>
        {t.backups.linkTitle}
      </T>
      <T variant="bodySm" color={c.mute} style={{ marginBottom: 24 }}>
        {t.backups.linkBody}
      </T>
      <InsetNote icon="alert">{t.backups.linkSkipWarning}</InsetNote>
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button label={t.backups.linkNow} onPress={onLink} />
        <Button label={t.backups.linkLater} variant="text" onPress={onSkip} />
      </Actions>
    </Screen>
  );
}
