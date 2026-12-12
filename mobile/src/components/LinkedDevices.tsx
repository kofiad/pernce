// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import { getMeta } from "../data/meta";
import { useData } from "../lib/hooks";
import { ADMIN_LOST, ADMIN_UNPROTECTED, syncV2 } from "../lib/syncV2";
import { useTheme } from "../lib/theme";
import { listDevices, removeDevices, type LinkedDevice } from "../sync/v2/account";
import { RecoveryKeyView, syncMessage, WarnCard } from "./SyncParts";
import { Actions, Button, ConfirmDialog, ErrorCard, Group, Link, NavHeader, Row, Screen, T, Toggle } from "./ui";

/** Linked devices (docs/design M34, M34a, M34c, W34): every device in the
 * signed list, last active, "This device", "Never joined"; log out any
 * other one (then the keys renew, by default with a new recovery key). */

const platformName = { ios: "iOS", android: "Android", web: "Web" } as const;

function ago(ms: number | null): string {
  if (!ms) return "";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 3600) return `Active ${Math.max(1, Math.floor(s / 60))} min ago`;
  if (s < 86400) return `Active ${Math.floor(s / 3600)} h ago`;
  return `Active ${Math.floor(s / 86400)} days ago`;
}

export function LinkedDevices() {
  const { c } = useTheme();
  const [devices, setDevices] = useState<LinkedDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<LinkedDevice | null>(null);
  const [newKey, setNewKey] = useState(true);
  const [busy, setBusy] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const adminLost = useData((d) => getMeta(d, ADMIN_LOST) === "1");
  const unprotected = useData((d) => getMeta(d, ADMIN_UNPROTECTED) === "1");

  const load = useCallback(() => {
    listDevices(syncV2).then(setDevices, (e) => setError(syncMessage(e)));
  }, []);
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
      <NavHeader parent={{ label: "Sync", href: "/sync" }} title="Linked devices" />
      {adminLost && !web ? (
        <>
          <WarnCard title="This phone can’t approve or log out devices">Its unlock changed, so it lost the key that protects these actions. Syncing still works.</WarnCard>
          <Button label="Link this phone again" variant="outline" icon="qr" onPress={() => router.push("/sync-link?role=new&relink=1")} style={{ marginTop: 16 }} />
        </>
      ) : null}
      {unprotected && !web ? (
        <WarnCard title="Set a passcode to protect these actions">This phone has no passcode, so anyone holding it unlocked can approve or log out devices.</WarnCard>
      ) : null}
      {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      {devices ? (
        <Group style={{ marginTop: 8 }}>
          {devices.map((d) => (
            <Row
              key={d.id}
              icon={d.platform === "web" ? "laptop" : "phone"}
              title={d.name}
              sub={[d.thisDevice ? (web ? "This browser" : "This device") : null, platformName[d.platform], d.thisDevice ? null : d.neverJoined ? "Never joined" : ago(d.lastSeenAt)].filter(Boolean).join(" · ")}
              chevron={false}
              right={d.thisDevice ? undefined : <Link small label="Log out" onPress={() => setConfirm(d)} />}
            />
          ))}
        </Group>
      ) : null}
      <T variant="caption" color={c.mute} style={{ marginTop: 12, marginBottom: 24 }}>
        Up to 8 devices. Logging one out renews the keys, so it can’t read anything new.
      </T>
      <Actions>
        <Button label={web ? "Link a phone" : "Link a device"} icon="plus" onPress={() => router.push(web ? "/sync-link?role=offer" : "/sync-link?role=approve")} />
      </Actions>
      <ConfirmDialog
        visible={confirm !== null}
        icon="out"
        title={`Log out “${confirm?.name ?? ""}”?`}
        body="It stops syncing at once and can’t read anything added after this. What it already has stays on it."
        confirmLabel="Log out"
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
            setError(syncMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Row title="Also make a new recovery key" sub="Recommended. Your old key stops working." chevron={false} right={<Toggle value={newKey} onChange={setNewKey} label="Also make a new recovery key" />} />
      </ConfirmDialog>
    </Screen>
  );
}

