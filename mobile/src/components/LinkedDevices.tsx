// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import { getMeta } from "../data/meta";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { ADMIN_LOST, ADMIN_UNPROTECTED, syncV2 } from "../lib/syncV2";
import type { Messages } from "../i18n";
import { useTheme } from "../lib/theme";
import { listDevices, removeDevices, type LinkedDevice } from "../sync/v2/account";
import { RecoveryKeyView, syncMessage, WarnCard } from "./SyncParts";
import { Actions, Button, ConfirmDialog, ErrorCard, Group, Link, NavHeader, Row, Screen, T, Toggle } from "./ui";

/** Linked devices (docs/design M34, M34a, M34c, W34): every device in the
 * signed list, last active, "This device", "Never joined"; log out any
 * other one (then the keys renew, by default with a new recovery key). */

const platformName = { ios: "iOS", android: "Android", web: "Web" } as const;

function ago(ms: number | null, t: Messages): string {
  if (!ms) return "";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 3600) return t.sync.activeMinutes(Math.max(1, Math.floor(s / 60)));
  if (s < 86400) return t.sync.activeHours(Math.floor(s / 3600));
  return t.sync.activeDays(Math.floor(s / 86400));
}

export function LinkedDevices() {
  const { c } = useTheme();
  const t = useT();
  const l = t.sync.devices;
  const [devices, setDevices] = useState<LinkedDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<LinkedDevice | null>(null);
  const [newKey, setNewKey] = useState(true);
  const [busy, setBusy] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const adminLost = useData((d) => getMeta(d, ADMIN_LOST) === "1");
  const unprotected = useData((d) => getMeta(d, ADMIN_UNPROTECTED) === "1");

  const load = useCallback(() => {
    listDevices(syncV2).then(setDevices, (e) => setError(syncMessage(e, t)));
  }, [t]);
  useEffect(load, [load]);

  if (recoveryKey) {
    return (
      <Screen narrow>
        <RecoveryKeyView recoveryKey={recoveryKey} onDone={() => setRecoveryKey(null)} />
      </Screen>
    );
  }

  const web = Platform.OS === "web";
  return (
    <Screen narrow>
      <NavHeader parent={{ label: t.sync.title, href: "/sync" }} title={t.sync.linkedDevices} />
      {adminLost && !web ? (
        <>
          <WarnCard title={l.adminLost}>{l.adminLostBody}</WarnCard>
          <Button label={l.linkPhoneAgain} variant="outline" icon="qr" onPress={() => router.push("/sync-link?role=new&relink=1")} style={{ marginTop: 16 }} />
        </>
      ) : null}
      {unprotected && !web ? (
        <WarnCard title={l.noPasscode}>{l.noPasscodeBody}</WarnCard>
      ) : null}
      {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      {devices ? (
        <Group style={{ marginTop: 8 }}>
          {devices.map((d) => (
            <Row
              key={d.id}
              icon={d.platform === "web" ? "laptop" : "phone"}
              title={d.name}
              sub={[d.thisDevice ? (web ? t.sync.thisBrowser : t.sync.thisDevice) : null, platformName[d.platform], d.thisDevice ? null : d.neverJoined ? l.neverJoined : ago(d.lastSeenAt, t)].filter(Boolean).join(" · ")}
              chevron={false}
              right={d.thisDevice ? undefined : <Link small label={t.sync.logOut} onPress={() => setConfirm(d)} />}
            />
          ))}
        </Group>
      ) : null}
      <T variant="caption" color={c.mute} style={{ marginTop: 12, marginBottom: 24 }}>
        {l.note}
      </T>
      <Actions>
        <Button label={web ? t.sync.linkPhone : t.sync.linkDevice} icon="plus" onPress={() => router.push(web ? "/sync-link?role=offer" : "/sync-link?role=approve")} />
      </Actions>
      <ConfirmDialog
        visible={confirm !== null}
        icon="out"
        title={l.logOutTitle(confirm?.name ?? "")}
        body={l.logOutBody}
        confirmLabel={t.sync.logOut}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          if (!confirm) return;
          setBusy(true);
          setError(null);
          try {
            const res = await removeDevices(syncV2, [confirm.id], { newRecoveryKey: newKey });
            setConfirm(null);
            load();
            if (res.recoveryKey) setRecoveryKey(res.recoveryKey);
          } catch (e) {
            setConfirm(null);
            setError(syncMessage(e, t));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Row title={l.newKey} sub={l.newKeyBody} chevron={false} right={<Toggle value={newKey} onChange={setNewKey} label={l.newKey} />} />
      </ConfirmDialog>
    </Screen>
  );
}

