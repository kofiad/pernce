// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { SYNC_V2_LIMITS } from "@pernce/core";
import { requestSync, serverUrl, syncV2 } from "../lib/syncV2";
import { useT } from "../lib/i18n";
import { useLayout } from "../lib/layout";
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

/** Modules a side of a link code, at error correction L. */
const QR_MODULES = 41;

/** Pixels a module: 8 in a dialog, fewer in a short window so the whole code
 * stays in view (404px is the rest of the dialog), and 6 on phones. At 4 a
 * phone's camera couldn't read it off a laptop. */
const qrModule = (wide: boolean, height: number) =>
  wide ? Math.min(8, Math.max(6, Math.floor((height - 404) / (QR_MODULES + 8)))) : 6;

/** link-code: dark modules on a white plate in both modes, a countdown. */
function LinkCode({ qr, startedAt, onExpired }: { qr: string; startedAt: number; onExpired: () => void }) {
  const { c } = useTheme();
  const l = useT().sync.link;
  const module = qrModule(useLayout().wide, useWindowDimensions().height);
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
      <View style={{ backgroundColor: "#fff", padding: module * 4, borderRadius: 12, borderWidth: 1, borderColor: c.hairline }} accessible accessibilityLabel={l.code}>
        <QRCode value={qr} size={module * QR_MODULES} ecl="L" color="#111" backgroundColor="#fff" />
      </View>
      <T variant="caption" color={c.mute} style={{ marginTop: 8 }}>
        {l.expiresIn(`${m}:${sec}`)}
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
  const t = useT();
  const l = t.sync.link;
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
      (e) => live && setError(syncMessage(e, t)),
    );
    return () => {
      live = false;
    };
    // Not `t`: a change of language shouldn't ask for a new code.
  }, [step.kind, replaces]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = step.kind === "show" || step.kind === "match" ? step.pending : null;
  const poll = useMemo(() => (pending ? () => pollLink(syncV2, pending) : null), [pending]);
  usePoll(
    poll,
    (approved) => setStep({ kind: "join", approved }),
    (e) => setError(syncMessage(e, t)),
  );

  // Joining by scanning the other device's code (role flip, mode 2).
  const onScanned = useCallback(
    async (text: string) => {
      try {
        setStep({ kind: "match", pending: await joinScannedOffer(syncV2, text, replaces) });
      } catch (e) {
        setError(syncMessage(e, t));
        setStep({ kind: "start" });
      }
    },
    [replaces, t],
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
        <Intro icon="user" title={l.joinTitle(approved.accountEmail)}>
          {l.joinBody}
        </Intro>
        <Group>
          <Row icon={Platform.OS === "web" ? "laptop" : "phone"} title={Platform.OS === "web" ? t.sync.thisBrowser : t.sync.thisDevice} value={approved.pending.entry.name} chevron={false} />
          {approver ? <Row icon="cloud" title={l.inAccount} value={l.devices(approved.list.devices.length - 1)} chevron={false} /> : null}
        </Group>
        {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={l.join}
            loading={busy}
            onPress={async () => {
              setBusy(true);
              try {
                await confirmJoin(syncV2, approved);
                void requestSync();
                onDone();
              } catch (e) {
                setError(syncMessage(e, t));
              } finally {
                setBusy(false);
              }
            }}
          />
          <Button
            label={t.common.cancel}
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
        <Intro title={l.checkTitle}>{l.checkBody}</Intro>
        <MatchingCode code={step.pending.matchingCode ?? ""} />
        <T variant="caption" color={c.mute} style={{ marginTop: 20 }}>
          {l.waiting}
        </T>
        {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label={t.common.cancel} variant="text" onPress={onCancel} />
        </Actions>
      </>
    );
  }

  return (
    <>
      <Intro title={t.sync.linkWithDevice}>{l.showBody(Platform.OS === "web")}</Intro>
      {step.kind === "show" ? <LinkCode qr={step.qr} startedAt={step.startedAt} onExpired={() => setStep({ kind: "start" })} /> : null}
      {Platform.OS === "web" ? (
        // A browser can't scan, so with no phone this is the way in (#77).
        <T variant="caption" color={c.mute} style={{ textAlign: "center", marginTop: 20 }}>
          {l.noPhone} <Link small label={t.sync.useRecoveryKey} onPress={onRecoveryKey} />
        </T>
      ) : null}
      {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        {Platform.OS !== "web" ? (
          <>
            <T variant="caption" color={c.mute} style={{ textAlign: "center" }}>
              {l.cantScan}
            </T>
            <Button label={l.scanInstead} variant="outline" icon="scan" onPress={() => setStep({ kind: "scan" })} />
          </>
        ) : null}
        <Button label={t.common.cancel} variant="text" onPress={onCancel} />
      </Actions>
    </>
  );
}

// ---------------------------------------------------------------------------
// The approving device

function ApproveView({ link, onDone, onCancel }: { link: LinkToApprove; onDone: () => void; onCancel: () => void }) {
  const t = useT();
  const l = t.sync.link;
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
      <Intro icon={link.req.platform === "web" ? "laptop" : "phone"} title={l.approveTitle(name)}>
        {link.matchingCode ? l.approveMatch : l.approveBody}
      </Intro>
      {link.matchingCode ? <MatchingCode code={link.matchingCode} /> : null}
      {replaced ? (
        <WarnCard title={l.replaces(replaced.name)}>
          {replaced.lastSeenAt ? `${l.lastActive(new Date(replaced.lastSeenAt).toLocaleDateString(t.locale))} ` : ""}
          {l.replacesBody}
        </WarnCard>
      ) : null}
      {!link.matchingCode ? (
        <Group style={{ marginTop: replaced ? 16 : 0 }}>
          <Row icon={link.req.platform === "web" ? "laptop" : "phone"} title={l.device} value={name} chevron={false} />
          <Row icon="globe" title={l.platform} value={platformName[link.req.platform]} chevron={false} />
        </Group>
      ) : null}
      {full ? (
        <>
          <WarnCard title={l.full}>{l.fullBody}</WarnCard>
          <Group style={{ marginTop: 8 }}>
            {devices!
              .filter((d) => !d.thisDevice)
              .map((d) => (
                <Row key={d.id} title={d.name} sub={platformName[d.platform]} chevron={false} right={<T variant="caption">{remove === d.id ? t.sync.logOut : ""}</T>} onPress={() => setRemove(d.id)} />
              ))}
          </Group>
        </>
      ) : null}
      {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button
          label={link.matchingCode ? l.match : replaced ? l.linkAndLogOut(replaced.name) : l.link}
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
              setError(syncMessage(e, t));
            } finally {
              setBusy(false);
            }
          }}
        />
        <Button label={t.common.cancel} variant="text" onPress={onCancel} />
      </Actions>
    </>
  );
}

/** A linked phone scans the new device's code (mode 1). */
export function ApproveScan({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const t = useT();
  const [link, setLink] = useState<LinkToApprove | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (link) return <ApproveView link={link} onDone={onDone} onCancel={onCancel} />;
  if (error) {
    return (
      <>
        <ErrorCard title={t.sync.didntWork}>{error}</ErrorCard>
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button label={t.sync.link.scanAgain} onPress={() => setError(null)} />
          <Button label={t.common.cancel} variant="text" onPress={onCancel} />
        </Actions>
      </>
    );
  }
  return (
    <SyncScanner
      server={getV2Account(db)?.server ?? serverUrl()}
      onCancel={onCancel}
      onCode={(text) => readScannedRequest(syncV2, text).then(setLink, (e) => setError(syncMessage(e, t)))}
    />
  );
}

/** A linked device shows a code for a new phone to scan (mode 2). */
export function OfferLink({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const t = useT();
  const [offer, setOffer] = useState<(Offer & { startedAt: number }) | null>(null);
  const [link, setLink] = useState<LinkToApprove | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = () =>
    offerLink(syncV2).then(
      (o) => setOffer({ ...o, startedAt: Date.now() }),
      (e) => setError(syncMessage(e, t)),
    );
  useEffect(() => {
    void begin();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const poll = useMemo(() => (offer && !link ? () => pollOffer(syncV2, offer) : null), [offer, link]);
  usePoll(poll, setLink, (e) => setError(syncMessage(e, t)));
  if (link) return <ApproveView link={link} onDone={onDone} onCancel={onCancel} />;
  return (
    <>
      <Intro title={t.sync.linkPhone}>{t.sync.link.offerBody}</Intro>
      {offer ? <LinkCode qr={offer.qr} startedAt={offer.startedAt} onExpired={() => void begin()} /> : null}
      {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button label={t.common.cancel} variant="text" onPress={onCancel} />
      </Actions>
    </>
  );
}
