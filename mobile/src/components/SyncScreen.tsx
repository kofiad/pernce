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
import { useLayout } from "../lib/layout";
import { requestSync, rotationDue, syncV2, timeAgo } from "../lib/syncV2";
import { useTheme } from "../lib/theme";
import { countOutbox } from "../sync/outbox";
import { cancelPendingStartOver, deleteCloudAccount, forget, leave, newRecoveryKey, removeDevices, rotate } from "../sync/v2/account";
import { clearV2, getScheduledStartOverAt, getTrust, getV2Status, setUntrusted, setV2State } from "../sync/v2/store";
import { HistoryCard } from "./SyncHistory";
import { Intro, RecoveryKeyView, syncMessage, WarnCard } from "./SyncParts";
import { Actions, Button, Card, ConfirmDialog, ErrorCard, Group, GroupLabel, IconButton, Inline, InsetNote, NavHeader, Row, Screen, T } from "./ui";

/** Settings → Sync (docs/design M26, M31, M31b, M32, W13, M36, M38): the intro when
 * not linked, the status when linked, and a screen for each way sync can
 * stop. English only, like the other sync screens. */

const FEATURES = [
  { icon: "qr", title: "No password", body: "Add a device by scanning a code from one that already syncs." },
  { icon: "lock", title: "End-to-end encrypted", body: "Only your devices hold the keys." },
  { icon: "key", title: "Recovery key", body: "In case you lose every device." },
];

export function SyncScreen() {
  const { c } = useTheme();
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
    const t = getTrust(d);
    return t ? parseDeviceList(fromBase64(t.listBytes)).devices.length : 0;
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
      setError(syncMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const header = <NavHeader parent={{ label: "Settings", href: "/settings" }} title="Sync" />;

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
    const choices: ViewStyle = wide ? { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 } : { gap: 12 };
    return (
      <Screen narrow>
        {header}
        <View style={{ marginTop: 16, marginBottom: 24 }}>
          <IconButton icon="cloud" label="Sync" px={72} iconVariant="xl" />
        </View>
        <T variant="title" style={{ marginBottom: 12 }}>
          Sync between your devices
        </T>
        <T variant="body" color={c.mute} style={{ marginBottom: 28 }}>
          Free. Your data is encrypted on this {web ? "browser" : "phone"} before it leaves, and the server deletes it after 30 days.
        </T>
        <View style={{ gap: 16 }}>
          {FEATURES.map((f) => (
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
              Already sync on another device?
            </T>
            <View style={choices}>
              <Button label="Link with your phone" icon="qr" onPress={() => router.push("/sync-link?role=new")} />
              <Button label="Use your recovery key" icon="key" variant="outline" onPress={() => router.push("/sync-auth?mode=add")} />
            </View>
            <T variant="caption" color={c.mute} style={{ marginTop: 16 }}>
              New to sync, or lost your devices?
            </T>
            <View style={choices}>
              <Button label="Create an account" variant="outline" onPress={() => router.push("/sync-auth?mode=create")} />
              <Button label="I don’t have my other devices" variant="text" onPress={() => router.push("/sync-auth?mode=recover")} />
            </View>
          </View>
        ) : (
          <Actions style={{ marginTop: "auto", paddingTop: 32 }}>
            <Button label="Link with another device" icon="qr" onPress={() => router.push("/sync-link?role=new")} />
            <Button label="Create an account" variant="outline" onPress={() => router.push("/sync-auth?mode=create")} />
            <Button label="I don’t have my other devices" variant="text" onPress={() => router.push("/sync-auth?mode=recover")} />
          </Actions>
        )}
      </Screen>
    );
  }

  if (status.state === "removed" || status.state === "account_reset" || status.state === "needs_link") {
    const title = status.state === "removed" ? "This device was logged out" : status.state === "account_reset" ? "The cloud copy was reset" : "This device’s sync keys are gone";
    const body =
      status.state === "removed"
        ? "Another of your devices logged it out of sync. Everything on this device is still here."
        : status.state === "account_reset"
          ? "Your sync was started over on another device. Everything on this device is still here; link it again to keep syncing."
          : "They were cleared (a restore, or a reset keychain). Everything on this device is still here.";
    return (
      <Screen narrow>
        {header}
        <Intro icon="out" title={title} top={16}>
          {body}
        </Intro>
        {error ? <ErrorCard title="That didn’t work">{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label="Link again" icon="qr" loading={busy === "relink"} onPress={() => linkAgain(status.state === "needs_link" ? (status.account?.deviceId ?? null) : null)} />
          <Button
            label="Keep using offline"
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
    const trust = getTrust(db);
    const forkName =
      why?.kind === "fork" && trust ? (parseDeviceList(fromBase64(trust.listBytes)).devices.find((d) => d.id === why.deviceId)?.name ?? "Another device") : null;
    return (
      <Screen narrow>
        {header}
        <Intro icon="shield" iconColor={c.warning} title="Sync is paused" top={16}>
          {forkName
            ? `“${forkName}” disagrees about your account’s keys. It may have been sent false keys while it was offline. Nothing more is uploaded until this is fixed.`
            : "The server sent something that doesn’t check out, so nothing more is uploaded until this is fixed."}
        </Intro>
        {forkName ? <InsetNote icon="info">The fix logs “{forkName}” out and makes a new recovery key. Then link it again: its own data is merged back in.</InsetNote> : null}
        {why?.kind !== "fork" && why ? <InsetNote icon="info">{why.kind === "record" ? `A change that doesn’t open: ${why.detail}.` : why.detail}</InsetNote> : null}
        {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          {why?.kind === "fork" ? (
            <Button
              label={`Log out “${forkName}”`}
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
          <Button label="Copy details" variant="text" icon="copy" onPress={() => Share.share({ message: `Pernce sync: ${JSON.stringify(why ?? {})}` }).catch(() => {})} />
        </Actions>
      </Screen>
    );
  }

  const renew = status.state === "keys_expired" || due !== null;
  return (
    <Screen narrow>
      {header}
      {startOverAt ? (
        <Card style={{ marginTop: 8, marginBottom: 8, borderColor: c.warning }}>
          <T variant="label" style={{ marginBottom: 4 }}>
            A start over is scheduled
          </T>
          <T variant="caption" color={c.mute} style={{ marginBottom: 12 }}>
            On {new Date(startOverAt).toLocaleString()}, your cloud copy will be erased and every device logged out. If this wasn’t you, cancel it now.
          </T>
          <Button
            label="Cancel the start over"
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
            Renew your sync keys
          </T>
          <T variant="caption" color={c.mute} style={{ marginBottom: 12 }}>
            {status.state === "keys_expired"
              ? "Your sync keys are more than 35 days old, so sync is paused until they’re renewed."
              : due === "needs_rotation"
                ? "A device was logged out. Renewing makes sure it can’t read anything new."
                : "Pernce renews your sync keys every month."}
          </T>
          <Button
            label="Renew now"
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
          <IconButton icon={status.lastError ? "alert" : "check"} label="Status" variant={status.lastError ? "soft" : "selected"} iconColor={status.lastError ? c.warning : undefined} />
          <View style={{ flex: 1 }}>
            <T variant="bodySm" weight="600">
              {status.lastError ? "Couldn’t sync" : status.awaitingHistory ? "Recent changes synced" : "Up to date"}
            </T>
            <T variant="caption" color={c.mute}>
              {status.lastError ?? "End-to-end encrypted"}
            </T>
          </View>
        </Inline>
        <Button label="Sync now" icon="refresh" loading={busy === "sync"} onPress={() => run("sync", async () => void (await requestSync()))} />
      </Card>
      <Card style={[{ marginTop: 8, marginBottom: 8 }, backedUpAt ? null : { borderColor: c.primary }]}>
        <Inline style={{ marginBottom: 12, alignItems: "flex-start" }}>
          <IconButton icon="lock" label="Backup" />
          <View style={{ flex: 1 }}>
            <T variant="bodySm" weight="600">
              {backedUpAt ? "Encrypted backup" : "Keep a backup"}
            </T>
            <T variant="caption" color={c.mute}>
              {backedUpAt
                ? "Your only full copy: the server deletes synced changes after 30 days. Only your recovery key opens it."
                : "Pernce’s server never holds your history — it deletes synced changes after 30 days. Make an encrypted backup so losing your devices doesn’t lose your data."}
            </T>
          </View>
        </Inline>
        <View style={{ gap: 12 }}>
          {/* Automatic backups to iCloud or Google Drive (M39a) are the better offer. */}
          {offerCloud ? <Button label="Turn on backups" icon="cloud" onPress={() => router.push("/backups")} /> : null}
          <Button
            label="Back up now"
            icon="upload"
            variant={backedUpAt || offerCloud ? "outline" : undefined}
            loading={busy === "backup"}
            onPress={() => run("backup", async () => void (await (backupsOn ? backUpToCloud({ signIn: "backup" }).catch(ignoreCancelled) : shareEncryptedBackup())))}
          />
        </View>
        <T variant="caption" color={c.stone} style={{ marginTop: 12 }}>
          {backedUpAt ? `Last backup ${timeAgo(backedUpAt)}` : "No backup yet"}
        </T>
      </Card>
      <Group>
        <Row title="Last synced" value={timeAgo(status.lastSyncAt)} chevron={false} />
        <Row title="Changes waiting to upload" value={String(pending)} chevron={false} />
      </Group>
      <GroupLabel>Devices</GroupLabel>
      <Group>
        <Row icon="qr" title="Linked devices" value={String(deviceCount)} onPress={() => router.push("/sync-devices")} />
        <Row icon="plus" title={web ? "Link a phone" : "Link a device"} onPress={() => router.push(web ? "/sync-link?role=offer" : "/sync-link?role=approve")} />
      </Group>
      <GroupLabel>Account</GroupLabel>
      <Group>
        <Row icon="mail" title={status.account?.email ?? ""} chevron={false} />
        <Row icon="key" title="Make a new recovery key" onPress={() => run("key", async () => setRecoveryKey((await newRecoveryKey(syncV2)).recoveryKey))} />
      </Group>
      {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: 28 }}>
        <Button label="Log out this device" variant="outline" icon="out" onPress={() => setDialog("leave")} />
        <Button label="Delete cloud account" variant="danger" icon="trash" onPress={() => setDialog("delete")} />
      </Actions>
      <ConfirmDialog
        visible={dialog === "leave"}
        icon="out"
        title="Log out this device?"
        body={
          deviceCount <= 1
            ? "It’s your only linked device. To get back into sync you’ll need your email and recovery key. Data here stays."
            : "This device stops syncing. Its data stays here, and your other devices keep syncing."
        }
        confirmLabel="Log out"
        busy={busy === "leave"}
        onCancel={() => setDialog(null)}
        onConfirm={() =>
          run("leave", async () => {
            await leave(syncV2);
            setDialog(null);
          })
        }
      >
        {deviceCount <= 1 ? <WarnCard title="Have your recovery key?">Without it, the only way back is to start over, which erases the cloud copy.</WarnCard> : null}
      </ConfirmDialog>
      <ConfirmDialog
        visible={dialog === "delete"}
        title="Delete the cloud account?"
        body="Every device is logged out and the server forgets the account. The data on each device stays."
        confirmLabel="Delete"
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
