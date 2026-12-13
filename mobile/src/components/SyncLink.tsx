// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { SYNC_V2_LIMITS } from "@pernce/core";
import { requestSync, serverUrl, syncV2 } from "../lib/syncV2";
import { useTheme } from "../lib/theme";
import {
  approveLink,
  cancelJoin,
  confirmJoin,
  joinScannedOffer,
  listDevices,
  offerLink,
  pollLink,
  pollOffer,
  readScannedRequest,
  startLink,
  type LinkApproved,
  type LinkToApprove,
  type LinkedDevice,
  type Offer,
  type PendingLink,
} from "../sync/v2/account";
import { getV2Account } from "../sync/v2/store";
import { db } from "../db/client";
import { SyncScanner } from "./SyncScanner";
import { Intro, MatchingCode, syncMessage, WarnCard } from "./SyncParts";
import { Actions, Button, ErrorCard, Group, Link, Row, T } from "./ui";

/** Linking (docs/design M29, M29a, M29b, M33, M33a, M33b, W29, W29a,
 * W33). `role`:
 * - "new": this device joins (it shows its code, or scans the other's);
 * - "approve": a linked phone scans the new device's code;
 * - "offer": a linked device (the web) shows a code for a new phone. */

const POLL_MS = 2000;
const platformName = { ios: "iOS", android: "Android", web: "Web" } as const;

/** Browsers can't scan a QR with a camera (SyncScanner.web), so an
 * end-to-end browser test can't link two contexts through the camera UI.
 * When — and only when — the harness sets `window.__PERNCE_E2E__` before
 * the app loads (web/tests/e2e-sync), two hooks let the test stand in for
 * the camera: the shown link code is published on `window`, and the joining
 * screen exposes its scan handler. The real app never sets the flag, so
 * production behaviour is unchanged. */
type E2EWindow = { __PERNCE_E2E__?: boolean; __PERNCE_E2E_CODE__?: string; __PERNCE_E2E_SCAN__?: (code: string) => void };
const e2eWindow = (): E2EWindow | null => (typeof window !== "undefined" && (window as E2EWindow).__PERNCE_E2E__ ? (window as E2EWindow) : null);

/** link-code: dark modules on a white plate in both modes, a countdown. */
function LinkCode({ qr, startedAt, onExpired }: { qr: string; startedAt: number; onExpired: () => void }) {
  const { c } = useTheme();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, SYNC_V2_LIMITS.linkTtlMs - (now - startedAt));
  useEffect(() => {
    if (left === 0) onExpired();
  }, [left, onExpired]);
  useEffect(() => {
    const w = e2eWindow();
    if (w) w.__PERNCE_E2E_CODE__ = qr;
  }, [qr]);
  const m = Math.floor(left / 60000);
  const sec = String(Math.floor((left % 60000) / 1000)).padStart(2, "0");
  return (
    <View style={{ alignItems: "center", marginBottom: 16 }}>
      <View style={{ backgroundColor: "#fff", padding: 16, borderRadius: 12, borderWidth: 1, borderColor: c.hairline }} accessible accessibilityLabel="Link code">
        <QRCode value={qr} size={200} color="#111" backgroundColor="#fff" />
      </View>
      <T variant="caption" color={c.mute} style={{ marginTop: 8 }}>
        Expires in {m}:{sec}
      </T>
    </View>
  );
}

/** Polls `fn` every 2 seconds while mounted; stops when it returns a value. */
function usePoll<T>(fn: (() => Promise<T | null>) | null, onValue: (v: T) => void, onError: (e: unknown) => void) {
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    if (!fn) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const v = await fn();
        if (!live.current) return;
        if (v) return onValue(v);
      } catch (e) {
        if (live.current) onError(e);
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      live.current = false;
      clearTimeout(timer);
    };
    // The caller passes a fresh fn when the step changes.
  }, [fn]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ---------------------------------------------------------------------------
// The new device

type NewStep = { kind: "start" } | { kind: "show"; qr: string; pending: PendingLink; startedAt: number } | { kind: "scan" } | { kind: "match"; pending: PendingLink } | { kind: "join"; approved: LinkApproved };

export function JoinLink({ onDone, onCancel, onRecoveryKey, replaces = null }: { onDone: () => void; onCancel: () => void; onRecoveryKey: () => void; replaces?: string | null }) {
  const { c } = useTheme();
  const [step, setStep] = useState<NewStep>({ kind: "start" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A new code whenever the flow is back at the start (first open, expiry, a failed scan).
  useEffect(() => {
    if (step.kind !== "start") return;
    let live = true;
    startLink(syncV2, replaces).then(
      ({ qr, pending }) => {
        if (!live) return;
        setError(null);
        setStep({ kind: "show", qr, pending, startedAt: Date.now() });
      },
      (e) => live && setError(syncMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [step.kind, replaces]);

  const pending = step.kind === "show" || step.kind === "match" ? step.pending : null;
  const poll = useMemo(() => (pending ? () => pollLink(syncV2, pending) : null), [pending]);
  usePoll(
    poll,
    (approved) => setStep({ kind: "join", approved }),
    (e) => setError(syncMessage(e)),
  );

  // Joining by scanning the other device's code (role flip, mode 2).
  const onScanned = useCallback(
    async (text: string) => {
      try {
        setStep({ kind: "match", pending: await joinScannedOffer(syncV2, text, replaces) });
      } catch (e) {
        setError(syncMessage(e));
        setStep({ kind: "start" });
      }
    },
    [replaces],
  );

  // Browser end-to-end test only: stand in for the camera (see e2eWindow).
  useEffect(() => {
    const w = e2eWindow();
    if (!w) return;
    w.__PERNCE_E2E_SCAN__ = onScanned;
    return () => {
      if (w.__PERNCE_E2E_SCAN__ === onScanned) delete w.__PERNCE_E2E_SCAN__;
    };
  }, [onScanned]);

  if (step.kind === "scan") {
    return <SyncScanner server={serverUrl()} onCancel={() => setStep({ kind: "start" })} onCode={onScanned} />;
  }

  if (step.kind === "join") {
    const { approved } = step;
    const approver = approved.list.devices.find((d) => d.id !== approved.pending.entry.id);
    return (
      <>
        <Intro icon="user" title={`Join the account of ${approved.accountEmail}?`}>
          This device’s data will be added to that account and kept in sync with its devices. Only join an account that’s yours.
        </Intro>
        <Group>
          <Row icon={Platform.OS === "web" ? "laptop" : "phone"} title={Platform.OS === "web" ? "This browser" : "This device"} value={approved.pending.entry.name} chevron={false} />
          {approver ? <Row icon="cloud" title="In this account" value={`${approved.list.devices.length - 1} device${approved.list.devices.length === 2 ? "" : "s"}`} chevron={false} /> : null}
        </Group>
        {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label="Join"
            loading={busy}
            onPress={async () => {
              setBusy(true);
              try {
                await confirmJoin(syncV2, approved);
                void requestSync();
                onDone();
              } catch (e) {
                setError(syncMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          />
          <Button
            label="Cancel"
            variant="text"
            onPress={async () => {
              await cancelJoin(syncV2, approved);
              onCancel();
            }}
          />
        </Actions>
      </>
    );
  }

  if (step.kind === "match") {
    return (
      <>
        <Intro title="Check the other device">It should show the same code. Approve there only if they match.</Intro>
        <MatchingCode code={step.pending.matchingCode ?? ""} />
        <T variant="caption" color={c.mute} style={{ marginTop: 20 }}>
          Waiting for approval…
        </T>
        {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label="Cancel" variant="text" onPress={onCancel} />
        </Actions>
      </>
    );
  }

  return (
    <>
      <Intro title="Link with another device">
        On a device that already syncs, open Sync → Linked devices → Link a device{Platform.OS === "web" ? " on your phone" : ""}, and scan this code.
      </Intro>
      {step.kind === "show" ? <LinkCode qr={step.qr} startedAt={step.startedAt} onExpired={() => setStep({ kind: "start" })} /> : null}
      {Platform.OS === "web" ? (
        // A browser can't scan, so with no phone this is the way in (#77).
        <T variant="caption" color={c.mute} style={{ textAlign: "center", marginTop: 20 }}>
          No phone? <Link small label="Use your recovery key" onPress={onRecoveryKey} />
        </T>
      ) : null}
      {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        {Platform.OS !== "web" ? (
          <>
            <T variant="caption" color={c.mute} style={{ textAlign: "center" }}>
              The other device can’t scan?
            </T>
            <Button label="Scan its code instead" variant="outline" icon="scan" onPress={() => setStep({ kind: "scan" })} />
          </>
        ) : null}
        <Button label="Cancel" variant="text" onPress={onCancel} />
      </Actions>
    </>
  );
}

// ---------------------------------------------------------------------------
// The approving device

function ApproveView({ link, onDone, onCancel }: { link: LinkToApprove; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<LinkedDevice[] | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  useEffect(() => {
    listDevices(syncV2).then(setDevices, () => setDevices([]));
  }, []);
  const replaced = link.req.replaces ? devices?.find((d) => d.id === link.req.replaces) : undefined;
  const full = (devices?.length ?? 0) >= SYNC_V2_LIMITS.maxDevices && !replaced;
  const name = link.req.name;
  const silent = syncV2.secrets.admin.silent;
  return (
    <>
      <Intro icon={link.req.platform === "web" ? "laptop" : "phone"} title={`Link “${name}”?`}>
        {link.matchingCode
          ? "Check that the other device shows the same code. If it doesn’t, cancel: someone else may have used the code."
          : "It will see all your synced data and be able to change it. Only link a device you’re holding or can see."}
      </Intro>
      {link.matchingCode ? <MatchingCode code={link.matchingCode} /> : null}
      {replaced ? (
        <WarnCard title={`This will log out “${replaced.name}”`}>
          {replaced.lastSeenAt ? `Last active ${new Date(replaced.lastSeenAt).toLocaleDateString()}. ` : ""}Only continue if that device was reset or replaced.
        </WarnCard>
      ) : null}
      {!link.matchingCode ? (
        <Group style={{ marginTop: replaced ? 16 : 0 }}>
          <Row icon={link.req.platform === "web" ? "laptop" : "phone"} title="Device" value={name} chevron={false} />
          <Row icon="globe" title="Platform" value={platformName[link.req.platform]} chevron={false} />
        </Group>
      ) : null}
      {full ? (
        <>
          <WarnCard title="You have 8 devices">Choose one to log out to make room.</WarnCard>
          <Group style={{ marginTop: 8 }}>
            {devices!
              .filter((d) => !d.thisDevice)
              .map((d) => (
                <Row key={d.id} title={d.name} sub={platformName[d.platform]} chevron={false} right={<T variant="caption">{remove === d.id ? "Log out" : ""}</T>} onPress={() => setRemove(d.id)} />
              ))}
          </Group>
        </>
      ) : null}
      {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button
          label={link.matchingCode ? "They match: link" : replaced ? `Link and log out “${replaced.name}”` : "Link"}
          icon={silent ? undefined : "face"}
          loading={busy}
          disabled={full && !remove}
          onPress={async () => {
            setBusy(true);
            setError(null);
            try {
              await approveLink(syncV2, link, { remove: remove ? [remove] : [] });
              onDone();
            } catch (e) {
              setError(syncMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        />
        <Button label="Cancel" variant="text" onPress={onCancel} />
      </Actions>
    </>
  );
}

/** A linked phone scans the new device's code (mode 1). */
export function ApproveScan({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [link, setLink] = useState<LinkToApprove | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (link) return <ApproveView link={link} onDone={onDone} onCancel={onCancel} />;
  if (error) {
    return (
      <>
        <ErrorCard title="That didn’t work">{error}</ErrorCard>
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label="Scan again" onPress={() => setError(null)} />
          <Button label="Cancel" variant="text" onPress={onCancel} />
        </Actions>
      </>
    );
  }
  return (
    <SyncScanner
      server={getV2Account(db)?.server ?? serverUrl()}
      onCancel={onCancel}
      onCode={(text) => readScannedRequest(syncV2, text).then(setLink, (e) => setError(syncMessage(e)))}
    />
  );
}

/** A linked device shows a code for a new phone to scan (mode 2). */
export function OfferLink({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [offer, setOffer] = useState<(Offer & { startedAt: number }) | null>(null);
  const [link, setLink] = useState<LinkToApprove | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = () =>
    offerLink(syncV2).then(
      (o) => setOffer({ ...o, startedAt: Date.now() }),
      (e) => setError(syncMessage(e)),
    );
  useEffect(() => {
    void begin();
  }, []);
  const poll = useMemo(() => (offer && !link ? () => pollOffer(syncV2, offer) : null), [offer, link]);
  usePoll(poll, setLink, (e) => setError(syncMessage(e)));
  if (link) return <ApproveView link={link} onDone={onDone} onCancel={onCancel} />;
  return (
    <>
      <Intro title="Link a phone">On your phone, open Pernce → Sync → Link with another device → Scan its code instead, and scan this code.</Intro>
      {offer ? <LinkCode qr={offer.qr} startedAt={offer.startedAt} onExpired={() => void begin()} /> : null}
      {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button label="Cancel" variant="text" onPress={onCancel} />
      </Actions>
    </>
  );
}
