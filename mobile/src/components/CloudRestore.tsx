import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { FoundBackup } from "../data/cloudBackup";
import { PASSKEY_MISMATCH, type BackupProfile } from "../data/encryptedBackup";
import { dateTimeLabel } from "../i18n";
import { cloudProvider, findBackupInCloud, restoreFromCloud } from "../lib/cloudBackups";
import { canOpenWithPasskey, passkeyOpener } from "../lib/encryptedBackups";
import { useT } from "../lib/i18n";
import { isPasskeyCancelled } from "../lib/passkeysShared";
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

/** True once it's known that this backup file opens with a passkey here
 * (it has one, and this device can use passkeys): M40, M25e. */
export function usePasskeyOpens(file: Uint8Array | null): boolean {
  // Which file the answer is for, so a new file starts at false.
  const [answer, setAnswer] = useState<{ file: Uint8Array; ok: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    if (file) void canOpenWithPasskey(file).then((ok) => live && setAnswer({ file, ok }));
    return () => {
      live = false;
    };
  }, [file]);
  return answer !== null && answer.file === file && answer.ok;
}

/** A restore error for the error card: a passkey that doesn't open the
 * backup gets M40b's title and copy; anything else its own message. */
export function restoreErrorOf(e: unknown, t: ReturnType<typeof useT>): { title: string; body: string } {
  const message = e instanceof Error ? e.message : String(e);
  if (message === PASSKEY_MISMATCH) return { title: t.backups.passkeyNoOpen, body: t.backups.passkeyNoOpenBody };
  return { title: t.common.somethingWentWrong, body: message };
}

/** Restores with the backup's passkey: unlocks it, then runs `restore`
 * with the opener. Closing the system sheet is not an error (null). */
export async function withPasskey<T>(file: Uint8Array, restore: (opener: Awaited<ReturnType<typeof passkeyOpener>>) => T | Promise<T>): Promise<T | null> {
  let opener;
  try {
    opener = await passkeyOpener(file);
  } catch (e) {
    if (isPasskeyCancelled(e)) return null;
    throw e;
  }
  return restore(opener);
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
 * is set up, with the recovery key or, when the backup has one and this
 * device can use it, the passkey (M40b for one that doesn't open it). The data is imported here; the profile is set up by the caller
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
  const [error, setError] = useState<{ title: string; body: string } | null>(null);
  const [busy, setBusy] = useState<"key" | "passkey" | null>(null);
  const passkeyOpens = usePasskeyOpens(found.bytes);

  async function restore(by: "key" | "passkey") {
    setBusy(by);
    setError(null);
    try {
      const restored = by === "key" ? await restoreFromCloud(found, key) : await withPasskey(found.bytes, (opener) => restoreFromCloud(found, opener));
      if (!restored) return setBusy(null);
      onRestored({ profile: restored.profile, synced: restored.syncMeta !== null });
    } catch (e) {
      setError(restoreErrorOf(e, t));
      setBusy(null);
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
        <ErrorCard title={error.title} style={{ marginTop: 16 }}>
          {error.body}
        </ErrorCard>
      ) : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button
          label={busy === "key" ? t.backups.restoring : t.backups.restore}
          loading={busy === "key"}
          disabled={busy !== null || key.replace(/[\s-]/g, "").length < 52}
          onPress={() => void restore("key")}
        />
        {passkeyOpens ? (
          <Button label={t.backups.usePasskey} variant="outline" icon="face" loading={busy === "passkey"} disabled={busy !== null} onPress={() => void restore("passkey")} />
        ) : null}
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
