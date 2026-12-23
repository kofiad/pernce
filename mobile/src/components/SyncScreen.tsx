// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { useState } from "react";
import { Platform, Share, View, type ViewStyle } from "react-native";
import { fromBase64, parseDeviceList } from "@pernce/core";
import { cloudBackupsOn } from "../data/cloudBackup";
import { db } from "../db/client";
import { backUpToCloud, cloudBackupsSupported } from "../lib/cloudBackups";
import { ignoreCancelled } from "../lib/googleAuthShared";
import { lastEncryptedBackup, shareEncryptedBackup } from "../lib/encryptedBackups";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { useLayout } from "../lib/layout";
import { requestSync, rotationDue, syncV2, timeAgo } from "../lib/syncV2";
import { translateError } from "../i18n";
import { useTheme } from "../lib/theme";
import { countOutbox } from "../sync/outbox";
import { cancelPendingStartOver, deleteCloudAccount, forget, leave, newRecoveryKey, removeDevices, rotate } from "../sync/v2/account";
import { clearV2, getScheduledStartOverAt, getTrust, getV2Status, setUntrusted, setV2State } from "../sync/v2/store";
import { HistoryCard } from "./SyncHistory";
import { Intro, RecoveryKeyView, syncMessage, WarnCard } from "./SyncParts";
import { Actions, Button, Card, ConfirmDialog, ErrorCard, Group, GroupLabel, IconButton, Inline, InsetNote, NavHeader, Row, Screen, T } from "./ui";

/** Settings → Sync (docs/design M26, M31, M31b, M32, W13, M36, M38): the intro when
 * not linked, the status when linked, and a screen for each way sync can
 * stop. */

export function SyncScreen() {
  const { c } = useTheme();
  const t = useT();
  const status = useData(getV2Status);
  const pending = useData((d) => (status.state === "on" ? countOutbox(d) + status.outbox : 0), [status.state, status.outbox]);
  const due = useData(() => rotationDue());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"leave" | "delete" | null>(null);
  const web = Platform.OS === "web";
  const { wide } = useLayout();
  const deviceCount = useData((d) => {
    const trust = getTrust(d);
    return trust ? parseDeviceList(fromBase64(trust.listBytes)).devices.length : 0;
  });
  const backedUpAt = useData(() => lastEncryptedBackup());
  const startOverAt = useData(() => getScheduledStartOverAt(db));
  const backupsOn = useData(cloudBackupsOn);
  const offerCloud = cloudBackupsSupported && !backupsOn;

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(syncMessage(e, t));
    } finally {
      setBusy(null);
    }
  }

  const header = <NavHeader parent={{ label: t.common.settings, href: "/settings" }} title={t.sync.title} />;

  if (recoveryKey) {
    return (
      <Screen narrow>
        {header}
        <RecoveryKeyView recoveryKey={recoveryKey} onDone={() => setRecoveryKey(null)} />
      </Screen>
    );
  }

  /** Forget this device's link (local data stays) and link again. */
  const linkAgain = (replaces: string | null) =>
    run("relink", async () => {
      await forget(syncV2);
      router.push(replaces ? `/sync-link?role=new&replaces=${replaces}` : "/sync-link?role=new");
    });

  if (status.state === "off") {
    const i = t.sync.intro;
    const features = [
      { icon: "qr", title: i.noPassword, body: i.noPasswordBody },
      { icon: "lock", title: i.encrypted, body: i.encryptedBody },
      { icon: "key", title: i.recoveryKey, body: i.recoveryKeyBody },
    ];
    const choices: ViewStyle = wide ? { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 } : { gap: 12 };
    return (
      <Screen narrow>
        {header}
        <View style={{ marginTop: 16, marginBottom: 24 }}>
          <IconButton icon="cloud" label={t.sync.title} px={72} iconVariant="xl" />
        </View>
        <T variant="title" style={{ marginBottom: 12 }}>
          {i.title}
        </T>
        <T variant="body" color={c.mute} style={{ marginBottom: 28 }}>
          {i.body(web)}
        </T>
        <View style={{ gap: 16 }}>
          {features.map((f) => (
            <Inline key={f.title} style={{ alignItems: "flex-start" }}>
              <IconButton icon={f.icon} size="sm" label={f.title} />
              <View style={{ flex: 1 }}>
                <T variant="label">{f.title}</T>
                <T variant="caption" color={c.mute}>
                  {f.body}
                </T>
              </View>
            </Inline>
          ))}
        </View>
        {web ? (
          // A browser can't scan: the two ways to join an account it can
          // use, then the rest (W13).
          <View style={{ paddingTop: 32, gap: 12 }}>
            <T variant="caption" color={c.mute}>
              {i.already}
            </T>
            <View style={choices}>
              <Button label={i.withPhone} icon="qr" onPress={() => router.push("/sync-link?role=new")} />
              <Button label={t.sync.useRecoveryKey} icon="key" variant="outline" onPress={() => router.push("/sync-auth?mode=add")} />
            </View>
            <T variant="caption" color={c.mute} style={{ marginTop: 16 }}>
              {i.newOrLost}
            </T>
            <View style={choices}>
              <Button label={t.sync.createAccount} variant="outline" onPress={() => router.push("/sync-auth?mode=create")} />
              <Button label={t.sync.noOtherDevices} variant="text" onPress={() => router.push("/sync-auth?mode=recover")} />
            </View>
          </View>
        ) : (
          <Actions style={{ marginTop: "auto", paddingTop: 32 }}>
            <Button label={t.sync.linkWithDevice} icon="qr" onPress={() => router.push("/sync-link?role=new")} />
            <Button label={t.sync.createAccount} variant="outline" onPress={() => router.push("/sync-auth?mode=create")} />
            <Button label={t.sync.noOtherDevices} variant="text" onPress={() => router.push("/sync-auth?mode=recover")} />
          </Actions>
        )}
      </Screen>
    );
  }

  if (status.state === "removed" || status.state === "account_reset" || status.state === "needs_link") {
    const s = t.sync.stopped;
    const [title, body] = status.state === "removed" ? [s.removed, s.removedBody] : status.state === "account_reset" ? [s.reset, s.resetBody] : [s.noKeys, s.noKeysBody];
    return (
      <Screen narrow>
        {header}
        <Intro icon="out" title={title} top={16}>
          {body}
        </Intro>
        {error ? <ErrorCard title={t.sync.didntWork}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label={s.linkAgain} icon="qr" loading={busy === "relink"} onPress={() => linkAgain(status.state === "needs_link" ? (status.account?.deviceId ?? null) : null)} />
          <Button
            label={s.keepOffline}
            variant="text"
            onPress={() => {
              clearV2(db);
              router.back();
            }}
          />
        </Actions>
      </Screen>
    );
  }

  if (status.state === "keys_untrusted") {
    const why = status.untrusted;
    const u = t.sync.untrusted;
    const trust = getTrust(db);
    const forkName =
      why?.kind === "fork" && trust ? (parseDeviceList(fromBase64(trust.listBytes)).devices.find((d) => d.id === why.deviceId)?.name ?? t.sync.anotherDevice) : null;
    return (
      <Screen narrow>
        {header}
        <Intro icon="shield" iconColor={c.warning} title={u.title} top={16}>
          {forkName ? u.fork(forkName) : u.other}
        </Intro>
        {forkName ? <InsetNote icon="info">{u.forkFix(forkName)}</InsetNote> : null}
        {why?.kind !== "fork" && why ? <InsetNote icon="info">{why.kind === "record" ? u.record(why.detail) : why.detail}</InsetNote> : null}
        {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          {why?.kind === "fork" ? (
            <Button
              label={u.logOut(forkName ?? t.sync.anotherDevice)}
              icon={web ? undefined : "face"}
              loading={busy === "fix"}
              onPress={() =>
                run("fix", async () => {
                  setUntrusted(db, null);
                  setV2State(db, "on");
                  const res = await removeDevices(syncV2, [why.deviceId], { newRecoveryKey: true });
                  if (res.recoveryKey) setRecoveryKey(res.recoveryKey);
                })
              }
            />
          ) : null}
          <Button label={u.copy} variant="text" icon="copy" onPress={() => Share.share({ message: `Pernce sync: ${JSON.stringify(why ?? {})}` }).catch(() => {})} />
        </Actions>
      </Screen>
    );
  }

  const renew = status.state === "keys_expired" || due !== null;
  const s = t.sync.status;
  return (
    <Screen narrow>
      {header}
      {startOverAt ? (
        <Card style={{ marginTop: 8, marginBottom: 8, borderColor: c.warning }}>
          <T variant="label" style={{ marginBottom: 4 }}>
            {t.sync.scheduled.title}
          </T>
          <T variant="caption" color={c.mute} style={{ marginBottom: 12 }}>
            {t.sync.scheduled.body(new Date(startOverAt).toLocaleString(t.locale))}
          </T>
          <Button
            label={t.sync.scheduled.cancel}
            small
            loading={busy === "cancel-start-over"}
            onPress={() =>
              run("cancel-start-over", async () => {
                await cancelPendingStartOver(syncV2);
                await requestSync();
              })
            }
          />
        </Card>
      ) : null}
      {renew && !web ? (
        <Card style={{ marginTop: 8, marginBottom: 8 }}>
          <T variant="label" style={{ marginBottom: 4 }}>
            {t.sync.renew.title}
          </T>
          <T variant="caption" color={c.mute} style={{ marginBottom: 12 }}>
            {status.state === "keys_expired" ? t.sync.renew.expired : due === "needs_rotation" ? t.sync.renew.removed : t.sync.renew.monthly}
          </T>
          <Button
            label={t.sync.renew.now}
            icon="face"
            small
            loading={busy === "renew"}
            onPress={() =>
              run("renew", async () => {
                await rotate(syncV2);
                setV2State(db, "on");
                await requestSync();
              })
            }
          />
        </Card>
      ) : null}
      {status.awaitingHistory ? <HistoryCard /> : null}
      <Card style={{ marginTop: 8, marginBottom: 8 }}>
        <Inline style={{ marginBottom: 16 }}>
          <IconButton icon={status.lastError ? "alert" : "check"} label={s.label} variant={status.lastError ? "soft" : "selected"} iconColor={status.lastError ? c.warning : undefined} />
          <View style={{ flex: 1 }}>
            <T variant="bodySm" weight="600">
              {status.lastError ? t.sync.couldntSync : status.awaitingHistory ? s.recent : s.upToDate}
            </T>
            <T variant="caption" color={c.mute}>
              {status.lastError ? translateError(status.lastError, t) : t.sync.intro.encrypted}
            </T>
          </View>
        </Inline>
        <Button label={s.syncNow} icon="refresh" loading={busy === "sync"} onPress={() => run("sync", async () => void (await requestSync()))} />
      </Card>
      <Card style={[{ marginTop: 8, marginBottom: 8 }, backedUpAt ? null : { borderColor: c.primary }]}>
        <Inline style={{ marginBottom: 12, alignItems: "flex-start" }}>
          <IconButton icon="lock" label={s.backup} />
          <View style={{ flex: 1 }}>
            <T variant="bodySm" weight="600">
              {backedUpAt ? s.encryptedBackup : s.keepBackup}
            </T>
            <T variant="caption" color={c.mute}>
              {backedUpAt ? s.hasBackup : s.noBackup}
            </T>
          </View>
        </Inline>
        <View style={{ gap: 12 }}>
          {/* Automatic backups to iCloud or Google Drive (M39a) are the better offer. */}
          {offerCloud ? <Button label={t.backups.turnOn} icon="cloud" onPress={() => router.push("/backups")} /> : null}
          <Button
            label={t.backups.backUpNow}
            icon="upload"
            variant={backedUpAt || offerCloud ? "outline" : undefined}
            loading={busy === "backup"}
            onPress={() => run("backup", async () => void (await (backupsOn ? backUpToCloud({ signIn: "backup" }).catch(ignoreCancelled) : shareEncryptedBackup())))}
          />
        </View>
        <T variant="caption" color={c.stone} style={{ marginTop: 12 }}>
          {backedUpAt ? s.lastBackup(timeAgo(backedUpAt, t)) : t.backups.noneYet}
        </T>
      </Card>
      <Group>
        <Row title={s.lastSynced} value={timeAgo(status.lastSyncAt, t)} chevron={false} />
        <Row title={s.waiting} value={String(pending)} chevron={false} />
      </Group>
      <GroupLabel>{s.devices}</GroupLabel>
      <Group>
        <Row icon="qr" title={t.sync.linkedDevices} value={String(deviceCount)} onPress={() => router.push("/sync-devices")} />
        <Row icon="plus" title={web ? t.sync.linkPhone : t.sync.linkDevice} onPress={() => router.push(web ? "/sync-link?role=offer" : "/sync-link?role=approve")} />
      </Group>
      <GroupLabel>{s.account}</GroupLabel>
      <Group>
        <Row icon="mail" title={status.account?.email ?? ""} chevron={false} />
        <Row icon="key" title={s.newKey} onPress={() => run("key", async () => setRecoveryKey((await newRecoveryKey(syncV2)).recoveryKey))} />
      </Group>
      {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: 28 }}>
        <Button label={s.logOutThis} variant="outline" icon="out" onPress={() => setDialog("leave")} />
        <Button label={s.deleteAccount} variant="danger" icon="trash" onPress={() => setDialog("delete")} />
      </Actions>
      <ConfirmDialog
        visible={dialog === "leave"}
        icon="out"
        title={s.logOutTitle}
        body={deviceCount <= 1 ? s.logOutOnly : s.logOutBody}
        confirmLabel={t.sync.logOut}
        busy={busy === "leave"}
        onCancel={() => setDialog(null)}
        onConfirm={() =>
          run("leave", async () => {
            await leave(syncV2);
            setDialog(null);
          })
        }
      >
        {deviceCount <= 1 ? <WarnCard title={s.haveKey}>{s.haveKeyBody}</WarnCard> : null}
      </ConfirmDialog>
      <ConfirmDialog
        visible={dialog === "delete"}
        title={s.deleteTitle}
        body={s.deleteBody}
        confirmLabel={t.sync.delete}
        busy={busy === "delete"}
        onCancel={() => setDialog(null)}
        onConfirm={() =>
          run("delete", async () => {
            await deleteCloudAccount(syncV2);
            setDialog(null);
          })
        }
      />
    </Screen>
  );
}
