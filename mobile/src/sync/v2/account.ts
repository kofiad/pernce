// SPDX-License-Identifier: AGPL-3.0-only
import {
  bundleSigMessage,
  bytesEqual,
  chainNext,
  chainStart,
  checkLinkRequest,
  deviceListFreshness,
  deviceListSigMessage,
  encodeBundle,
  encodeDeviceList,
  encodeTransition,
  envelopeDataAad,
  envelopeSeedAad,
  formatLinkQr,
  fromBase64,
  headReportMessage,
  LINK_ID_BYTES,
  LINK_SECRET_BYTES,
  linkApprovalTag,
  linkMatchingCode,
  linkRequestMac,
  normalizeDeviceName,
  parseDeviceList,
  parseLinkQr,
  rotateBundle,
  startOverFinalizeMessage,
  SYNC_V2_LIMITS,
  toBase64,
  toBase64Url,
  type Bundle,
  type DeviceEntry,
  type DeviceList,
  type LinkPollResponse,
  type LinkRequest,
  type LinkRequestWire,
  type SignedListWire,
} from "@pernce/core";
import { formatRecoveryKey, parseRecoveryKey } from "../recoveryKey";
import { notifyChange } from "../../data/changes";
import { getMeta, rotationCutoff, setMeta } from "../../data/meta";
import { SyncV2Error } from "./api";
import { nowOf, type DeviceKeys, type NewDevice, type V2Context } from "./context";
import {
  checkEnvelopeData,
  makeEnvelope,
  newSignKey,
  openRecoveryBundle,
  randomBytes,
  recoveryKeys,
  sealOwnSeed,
  seedMatchesAccount,
  signEd25519,
  verifyEd25519,
  wrapRecoveryBundle,
} from "../keys";
import { answerHandoff, pullAll, stopWaitingIfAlone } from "./relay";
import { checkpoint, getDigest, headClaim, noteOwnRotation, resetStream, stateKnown } from "./digest";
import {
  clearV2,
  getSealedSeed,
  getCursor,
  setAwaitingHistory,
  setCursor,
  setFirstCatchUp,
  setHandoffWanted,
  setHeadPosted,
  setSealedSeed,
  setTrust,
  setUntrusted,
  setV2Account,
  setV2State,
  type Trust,
} from "./store";
import { adoptKeys, checkList, requireTrust, storeBundle, untrusted, withList } from "./trust";

/** Account, linking, devices, rotation, recovery and start over for sync
 * v2 (docs/sync-v2-plan.md 4.2 to 4.8). Every function takes the injected
 * context; nothing here imports React Native or Expo. */

const ROTATE_ATTEMPTS = 5;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** The seed part opens only with the admin key (D10): on phones, behind
 * the OS unlock. Null if the user declined or the key is gone. */
async function openSeed(ctx: V2Context, secrets: DeviceKeys, reason: string): Promise<Uint8Array | null> {
  const sealed = getSealedSeed(ctx.db);
  const trust = requireTrust(ctx);
  if (!sealed || sealed.keyVersion !== trust.keyVersion) return null;
  const seed = await ctx.secrets.admin.open(fromBase64(sealed.sealed), envelopeSeedAad(secrets.deviceId, sealed.keyVersion), reason);
  if (!seed) return null;
  if (!seedMatchesAccount(seed, fromBase64(trust.accountPub))) untrusted(ctx, { kind: "keys", detail: "the account key this device holds doesn't match" });
  return seed;
}

async function requireSeed(ctx: V2Context, secrets: DeviceKeys, reason: string): Promise<Uint8Array> {
  const seed = await openSeed(ctx, secrets, reason);
  if (!seed) throw new Error("This needs your device's unlock (Face ID, fingerprint or passcode).");
  return seed;
}

async function requireSecrets(ctx: V2Context): Promise<DeviceKeys> {
  const s = await ctx.secrets.getDevice();
  if (!s) {
    setV2State(ctx.db, "needs_link");
    throw new Error("This device's sync keys are gone. Link it again.");
  }
  return s;
}

/** A fresh device identity from the platform's secret store (on the web,
 * non-extractable WebCrypto keys), plus the admin key. Kept only once the
 * device joins. */
async function newIdentity(ctx: V2Context): Promise<{ secrets: NewDevice; entry: DeviceEntry }> {
  const secrets = await ctx.secrets.newDevice();
  const adminPub = await ctx.secrets.admin.create(secrets.boxPub);
  const entry: DeviceEntry = {
    id: secrets.deviceId,
    name: normalizeDeviceName(ctx.deviceName) || "Device",
    platform: ctx.platform,
    signPub: secrets.signPub,
    boxPub: secrets.boxPub,
    adminPub,
    addedAt: nowOf(ctx),
  };
  return { secrets, entry };
}

function signList(seed: Uint8Array, list: DeviceList): SignedListWire {
  const bytes = encodeDeviceList(list);
  return { listBytes: toBase64(bytes), listSig: toBase64(signEd25519(seed, deviceListSigMessage(bytes))) };
}

/** Every local row is offered to the relay once (outbox.ts reads this
 * mark): data made before joining, or under another account, goes up. */
function queueEverything(ctx: V2Context) {
  setMeta(ctx.db, "sync_push_all", "1");
}

/** Saves a joined device: its secrets, the trust state, the bundle and its
 * sealed seed, then gets a token and posts its head report. */
async function join(
  ctx: V2Context,
  input: {
    secrets: NewDevice;
    account: { accountId: string; email: string };
    trust: Trust;
    bundleBytes: Uint8Array;
    sealedSeed: Uint8Array;
    keyVersion: number;
    cursor: number;
    wantHandoff: boolean;
    /** joined without a snapshot of the relay's history (recovery) */
    firstCatchUp?: boolean;
    /** the rest of the history is to come from another device (#77) */
    awaitingHistory?: boolean;
  },
) {
  const { db } = ctx;
  await input.secrets.save();
  db.transaction((tx) => {
    clearV2(tx);
    setV2Account(tx, { accountId: input.account.accountId, email: input.account.email, deviceId: input.secrets.deviceId, server: ctx.api.audience });
    setTrust(tx, input.trust);
    setSealedSeed(tx, { keyVersion: input.keyVersion, sealed: toBase64(input.sealedSeed) });
    setCursor(tx, input.cursor);
    setHandoffWanted(tx, input.wantHandoff);
    setFirstCatchUp(tx, !!input.firstCatchUp);
    setAwaitingHistory(tx, !!input.awaitingHistory);
    // The device knows the whole stream only if it starts at its beginning
    // (a new account, a start over, a recovery before anything was pruned);
    // a linked device learns it from its handoff (4.12).
    resetStream(tx, !input.wantHandoff && !(input.firstCatchUp && input.cursor > 0));
    setV2State(tx, "on");
    queueEverything({ ...ctx, db: tx });
  });
  await storeBundle(ctx, input.secrets, input.bundleBytes);
  ctx.api.forget();
  await postHead(ctx, input.secrets);
  notifyChange();
}

/** Posts this device's signed view of the chain (D9) and its state digest
 * at its cursor (4.12), if either changed. */
export async function postHead(ctx: V2Context, secrets: DeviceKeys) {
  const trust = requireTrust(ctx);
  const head = trust.chainHeads[trust.keyVersion];
  const claim = headClaim(ctx.db, getCursor(ctx.db));
  const stateDigest = toBase64(claim.stateDigest);
  const mark = `${trust.keyVersion}:${head}:${claim.appliedSeq}:${stateDigest}`;
  if (getMeta(ctx.db, "v2_head_posted") === mark) return;
  const chainHead = fromBase64(head);
  const sig = await secrets.sign(headReportMessage({ deviceId: secrets.deviceId, keyVersion: trust.keyVersion, chainHead, ...claim }));
  await ctx.api.postHead({ keyVersion: trust.keyVersion, chainHead: head, appliedSeq: claim.appliedSeq, stateDigest, sig: toBase64(sig) });
  setHeadPosted(ctx.db, mark);
}

// ---------------------------------------------------------------------------
// Creating an account (4.2)

export async function startCreateAccount(ctx: V2Context, email: string) {
  await ctx.api.signup(normalizeEmail(email));
}

/** Makes the account's keys and the first device, and shows the recovery
 * key once (returned, never stored). */
export async function finishCreateAccount(ctx: V2Context, emailInput: string, code: string): Promise<{ recoveryKey: string }> {
  const email = normalizeEmail(emailInput);
  const { secrets, entry } = await newIdentity(ctx);
  const account = newSignKey();
  const recoveryKey = randomBytes(32);
  const recovery = recoveryKeys(recoveryKey);
  const head = chainStart(1, account.pub);
  const bundle: Bundle = { keyVersion: 1, chainHead: head, recoveryPub: recovery.box.pub, recoveryAuth: recovery.auth, keyring: [{ version: 1, cutoffHlc: null, dataKey: randomBytes(32) }] };
  const bundleBytes = encodeBundle(bundle);
  const bundleSig = signEd25519(account.seed, bundleSigMessage(bundleBytes));
  const list: DeviceList = { listVersion: 1, keyVersion: 1, issuedAt: nowOf(ctx), devices: [entry] };
  const signed = signList(account.seed, list);
  const env = makeEnvelope(entry, 1, bundleBytes, bundleSig, account.seed);
  const res = await ctx.api.verify({
    email,
    code: code.trim(),
    accountPublicKey: toBase64(account.pub),
    ...signed,
    wrappedRecovery: toBase64(wrapRecoveryBundle(bundle, bundleBytes, account.seed)),
    envelope: { data: toBase64(env.data), seed: toBase64(env.seed) },
  });
  await join(ctx, {
    secrets,
    account: { accountId: res.accountId, email },
    trust: { accountPub: toBase64(account.pub), keyVersion: 1, listVersion: 1, ...signed, chainHeads: { 1: toBase64(head) }, seenDevices: { [entry.id]: toBase64(entry.signPub) } },
    bundleBytes,
    sealedSeed: env.seed,
    keyVersion: 1,
    cursor: res.cursor,
    wantHandoff: false,
  });
  return { recoveryKey: formatRecoveryKey(recoveryKey) };
}

// ---------------------------------------------------------------------------
// Linking: the new device (4.4)

export type PendingLink = {
  linkId: Uint8Array;
  k: Uint8Array;
  pollToken: string;
  secrets: NewDevice;
  entry: DeviceEntry;
  req: LinkRequest;
  /** mode 2: the matching code to show */
  matchingCode: string | null;
};

function requestOf(entry: DeviceEntry, replaces: string | null): LinkRequest {
  return { deviceId: entry.id, name: entry.name, platform: entry.platform, signPub: entry.signPub, boxPub: entry.boxPub, adminPub: entry.adminPub, replaces };
}

const requestWire = (q: LinkRequest): LinkRequestWire => ({
  deviceId: q.deviceId,
  name: q.name,
  platform: q.platform,
  signPub: toBase64(q.signPub),
  boxPub: toBase64(q.boxPub),
  adminPub: toBase64(q.adminPub),
  replaces: q.replaces,
});

const requestFromWire = (w: LinkRequestWire): LinkRequest => ({ ...w, signPub: fromBase64(w.signPub), boxPub: fromBase64(w.boxPub), adminPub: fromBase64(w.adminPub) });

/** Mode 1: the new device posts its request and returns the QR code to
 * show. `replaces`: this device's old id, if it lost its keys. */
export async function startLink(ctx: V2Context, replaces: string | null = null): Promise<{ qr: string; pending: PendingLink }> {
  const { secrets, entry } = await newIdentity(ctx);
  const linkId = randomBytes(LINK_ID_BYTES);
  const k = randomBytes(LINK_SECRET_BYTES);
  const req = requestOf(entry, replaces);
  const { pollToken } = await ctx.api.createLinkRequest({ linkId: toBase64Url(linkId), req: requestWire(req), mac: toBase64(linkRequestMac(k, linkId, req)) });
  return { qr: formatLinkQr({ origin: ctx.api.audience, linkId, k }), pending: { linkId, k, pollToken, secrets, entry, req, matchingCode: null } };
}

/** Mode 2: the new device scanned a linked device's QR code and joins its
 * offer. Returns the matching code to show. */
export async function joinScannedOffer(ctx: V2Context, qrText: string, replaces: string | null = null): Promise<PendingLink> {
  const qr = parseLinkQr(qrText);
  if (!qr) throw new Error("That isn't a Pernce link code.");
  if (qr.origin !== ctx.api.audience) throw new Error("That code is for another sync server.");
  const { secrets, entry } = await newIdentity(ctx);
  const req = requestOf(entry, replaces);
  const { pollToken } = await ctx.api.joinOffer(toBase64Url(qr.linkId), { req: requestWire(req), mac: toBase64(linkRequestMac(qr.k, qr.linkId, req)) });
  return { linkId: qr.linkId, k: qr.k, pollToken, secrets, entry, req, matchingCode: linkMatchingCode(qr.k, qr.linkId, req) };
}

export type LinkApproved = {
  pending: PendingLink;
  accountId: string;
  /** from the server's own records: shown in "Join the account of …?" */
  accountEmail: string;
  accountPub: Uint8Array;
  keyVersion: number;
  signed: SignedListWire;
  list: DeviceList;
  bundleBytes: Uint8Array;
  bundle: Bundle;
  envelopeSeed: Uint8Array;
};

/** Polls for the approval and checks it: the tag (keyed by the QR secret,
 * so the server can't forge the envelope), bundleSig and the list under
 * the account key the tag vouches for, and this device in the list. Null
 * while pending. */
export async function pollLink(ctx: V2Context, pending: PendingLink): Promise<LinkApproved | null> {
  const res: LinkPollResponse = await ctx.api.pollLink(toBase64Url(pending.linkId), pending.pollToken);
  if (res.status === "pending") return null;
  const accountPub = fromBase64(res.accountPublicKey);
  const envData = fromBase64(res.envelope.data);
  const envSeed = fromBase64(res.envelope.seed);
  const tag = linkApprovalTag(pending.k, pending.linkId, pending.req, { accountPub, listBytes: fromBase64(res.listBytes), envelopeData: envData, envelopeSeed: envSeed });
  if (!bytesEqual(tag, fromBase64(res.tag))) throw new Error("The approval doesn't match this link code. Start again.");
  const opened = checkEnvelopeData(await pending.secrets.open(envData, envelopeDataAad(pending.entry.id, res.keyVersion)), res.keyVersion, accountPub);
  if (!opened) throw new Error("The keys from the other device don't check out. Start again.");
  const listBytes = fromBase64(res.listBytes);
  const list = parseDeviceList(listBytes);
  if (!verifyEd25519(fromBase64(res.listSig), deviceListSigMessage(listBytes), accountPub) || list.keyVersion !== res.keyVersion) {
    throw new Error("The device list from the other device doesn't check out.");
  }
  if (!list.devices.some((d) => d.id === pending.entry.id)) throw new Error("This device isn't in the account's list.");
  return {
    pending,
    accountId: res.accountId,
    accountEmail: res.accountEmail,
    accountPub,
    keyVersion: res.keyVersion,
    signed: { listBytes: res.listBytes, listSig: res.listSig },
    list,
    bundleBytes: opened.bundleBytes,
    bundle: opened.bundle,
    envelopeSeed: envSeed,
  };
}

/** "Join": the device is in. Its history comes from the approving
 * device's handoff, then it pulls and pushes like any linked device. */
export async function confirmJoin(ctx: V2Context, a: LinkApproved) {
  const seen: Record<string, string> = {};
  for (const d of a.list.devices) seen[d.id] = toBase64(d.signPub);
  await join(ctx, {
    secrets: a.pending.secrets,
    account: { accountId: a.accountId, email: a.accountEmail },
    trust: {
      accountPub: toBase64(a.accountPub),
      keyVersion: a.keyVersion,
      listVersion: a.list.listVersion,
      ...a.signed,
      chainHeads: { [a.keyVersion]: toBase64(a.bundle.chainHead) },
      seenDevices: seen,
    },
    bundleBytes: a.bundleBytes,
    sealedSeed: a.envelopeSeed,
    keyVersion: a.keyVersion,
    cursor: 0,
    wantHandoff: true,
  });
}

/** "Cancel" at "Join the account of …?": the device is already in the
 * list, so it takes itself out properly (leave, which sets
 * needs_rotation), then forgets everything. Nothing was uploaded. If the
 * leave fails, the keys are wiped anyway and the entry shows as "Never
 * joined" until someone removes it. */
export async function cancelJoin(ctx: V2Context, a: LinkApproved) {
  try {
    // Stored first: the leave needs a token, and on the web the admin key
    // is the box key.
    await a.pending.secrets.save();
    ctx.api.forget();
    const seed = await ctx.secrets.admin.open(a.envelopeSeed, envelopeSeedAad(a.pending.entry.id, a.keyVersion), "Leave the account you didn't join");
    if (seed && seedMatchesAccount(seed, a.accountPub)) {
      const list = { ...a.list, listVersion: a.list.listVersion + 1, issuedAt: nowOf(ctx), devices: a.list.devices.filter((d) => d.id !== a.pending.entry.id) };
      await ctx.api.leave(signList(seed, list));
    }
  } catch {
    // The entry stays until someone removes it.
  } finally {
    await ctx.secrets.clearDevice();
    await ctx.secrets.admin.clear();
    ctx.api.forget();
  }
}

// ---------------------------------------------------------------------------
// Linking: the approving device

export type LinkToApprove = { linkId: Uint8Array; k: Uint8Array; req: LinkRequest; matchingCode: string | null };

/** Mode 1: the approving device scanned the new device's QR code. Reads
 * the request and checks its MAC with the secret from the code. */
export async function readScannedRequest(ctx: V2Context, qrText: string): Promise<LinkToApprove> {
  const qr = parseLinkQr(qrText);
  if (!qr) throw new Error("That isn't a Pernce link code.");
  if (qr.origin !== ctx.api.audience) throw new Error("That code is for another sync server.");
  const status = await ctx.api.linkStatus(toBase64Url(qr.linkId));
  if (status.status !== "requested") throw new Error("That device hasn't asked to link yet.");
  return checkRequest(qr.linkId, qr.k, status.req, status.mac, null);
}

function checkRequest(linkId: Uint8Array, k: Uint8Array, wire: LinkRequestWire, mac: string, mode2: boolean | null): LinkToApprove {
  const req = requestFromWire(wire);
  checkLinkRequest(req);
  if (!bytesEqual(linkRequestMac(k, linkId, req), fromBase64(mac))) throw new Error("This request doesn't match the code. Start again.");
  return { linkId, k, req, matchingCode: mode2 ? linkMatchingCode(k, linkId, req) : null };
}

export type Offer = { linkId: Uint8Array; k: Uint8Array; qr: string };

/** Mode 2: the approving device shows a QR code for a new phone to scan. */
export async function offerLink(ctx: V2Context): Promise<Offer> {
  const linkId = randomBytes(LINK_ID_BYTES);
  const k = randomBytes(LINK_SECRET_BYTES);
  await ctx.api.createOffer(toBase64Url(linkId));
  return { linkId, k, qr: formatLinkQr({ origin: ctx.api.audience, linkId, k }) };
}

/** Mode 2: has a phone joined the offer? Returns it with the matching code
 * to compare, or null while waiting. */
export async function pollOffer(ctx: V2Context, offer: Offer): Promise<LinkToApprove | null> {
  const status = await ctx.api.linkStatus(toBase64Url(offer.linkId));
  if (status.status === "open") return null;
  return checkRequest(offer.linkId, offer.k, status.req, status.mac, true);
}

/** "Link": adds the device (and removes `remove`, or the entry it
 * replaces), behind the OS unlock, then hands it the history. Removals
 * rotate the keys right after. */
export async function approveLink(ctx: V2Context, link: LinkToApprove, opts: { remove?: string[] } = {}) {
  const secrets = await requireSecrets(ctx);
  const seed = await requireSeed(ctx, secrets, `Link "${link.req.name}"`);
  for (let attempt = 0; ; attempt++) {
    const bundle = await adoptKeys(ctx, secrets, await ctx.api.keys(requireTrust(ctx).keyVersion));
    const trust = requireTrust(ctx);
    if (bundle.keyVersion !== trust.keyVersion) throw new Error("Keys changed; try again.");
    const current = parseDeviceList(fromBase64(trust.listBytes));
    const remove = new Set([...(opts.remove ?? []), ...(link.req.replaces ? [link.req.replaces] : [])]);
    remove.delete(secrets.deviceId);
    const q = link.req;
    const entry: DeviceEntry = { id: q.deviceId, name: q.name, platform: q.platform, signPub: q.signPub, boxPub: q.boxPub, adminPub: q.adminPub, addedAt: nowOf(ctx) };
    const list: DeviceList = {
      listVersion: trust.listVersion + 1,
      keyVersion: trust.keyVersion,
      issuedAt: nowOf(ctx),
      devices: [...current.devices.filter((d) => !remove.has(d.id)), entry],
    };
    const signed = signList(seed, list);
    const bundleBytes = encodeBundle(bundle);
    const env = makeEnvelope(entry, trust.keyVersion, bundleBytes, signEd25519(seed, bundleSigMessage(bundleBytes)), seed);
    const tag = linkApprovalTag(link.k, link.linkId, link.req, { accountPub: fromBase64(trust.accountPub), listBytes: fromBase64(signed.listBytes), envelopeData: env.data, envelopeSeed: env.seed });
    try {
      await ctx.api.approveLink(toBase64Url(link.linkId), { ...signed, envelope: { data: toBase64(env.data), seed: toBase64(env.seed) }, tag: toBase64(tag) });
    } catch (e) {
      if (e instanceof SyncV2Error && (e.code === "devices_changed" || e.code === "key_changed") && attempt < 3) continue;
      throw e;
    }
    setTrust(ctx.db, withList(trust, signed, list));
    // History for the new device (4.11): this device is here now.
    const pulled = await pullAll(ctx, secrets);
    if (!pulled.gap && !pulled.expired) {
      try {
        await answerHandoff(ctx, secrets, pulled.bundle, entry.id);
      } catch (e) {
        // The device is linked and its request stays open: the next sync
        // answers it, or says why it can't (#87).
        console.warn("Sync: couldn't send the history to the new device", e);
      }
    }
    if (remove.size > 0) await rotateWithSeed(ctx, secrets, seed, {});
    notifyChange();
    return;
  }
}

// ---------------------------------------------------------------------------
// Devices (4.5)

export type LinkedDevice = DeviceEntry & { lastSeenAt: number | null; thisDevice: boolean; neverJoined: boolean };

/** The account's devices, from the signed list (checked), with last-seen
 * times and the "never joined" mark (no head report yet). */
export async function listDevices(ctx: V2Context): Promise<LinkedDevice[]> {
  const secrets = await requireSecrets(ctx);
  // Follow any rotation first: a newer list is signed by the newer key.
  await adoptKeys(ctx, secrets, await ctx.api.keys(requireTrust(ctx).keyVersion));
  const res = await ctx.api.devices();
  const trust = requireTrust(ctx);
  const list = checkList(ctx, res, fromBase64(trust.accountPub), trust, { allowSame: false });
  setTrust(ctx.db, withList(trust, res, list));
  const status = new Map(res.devices.map((d) => [d.id, d]));
  return list.devices.map((d) => ({
    ...d,
    lastSeenAt: status.get(d.id)?.lastSeenAt ?? null,
    thisDevice: d.id === secrets.deviceId,
    neverJoined: !status.get(d.id)?.head,
  }));
}

/** Logs other devices out: removal first (they're out at once and can't
 * push), then a rotation, by default with a new recovery key, since a
 * removed device knows the current recoveryAuth (4.6). Returns the new
 * recovery key when one was made. */
export async function removeDevices(ctx: V2Context, ids: string[], opts: { newRecoveryKey?: boolean } = {}): Promise<{ recoveryKey: string | null }> {
  const secrets = await requireSecrets(ctx);
  const seed = await requireSeed(ctx, secrets, "Log out a device");
  await removeFromList(ctx, secrets, seed, ids);
  return rotateWithSeed(ctx, secrets, seed, { newRecoveryKey: opts.newRecoveryKey ?? true });
}

/** Signs and sends the list without `ids` (never without this device). The
 * caller rotates the keys right after. */
async function removeFromList(ctx: V2Context, secrets: DeviceKeys, seed: Uint8Array, ids: string[]) {
  for (let attempt = 0; ; attempt++) {
    await adoptKeys(ctx, secrets, await ctx.api.keys(requireTrust(ctx).keyVersion));
    const trust = requireTrust(ctx);
    const current = parseDeviceList(fromBase64(trust.listBytes));
    const list: DeviceList = { ...current, listVersion: trust.listVersion + 1, issuedAt: nowOf(ctx), devices: current.devices.filter((d) => !ids.includes(d.id) || d.id === secrets.deviceId) };
    const signed = signList(seed, list);
    try {
      await ctx.api.removeDevices(signed);
    } catch (e) {
      if (e instanceof SyncV2Error && e.code === "devices_changed" && attempt < 3) continue;
      throw e;
    }
    setTrust(ctx.db, withList(trust, signed, list));
    return;
  }
}

/** "Log out this device": takes itself out of the list (the next
 * foreground device rotates), then forgets the account. Local data stays. */
export async function leave(ctx: V2Context) {
  const secrets = await requireSecrets(ctx);
  const seed = await requireSeed(ctx, secrets, "Log out this device");
  const trust = requireTrust(ctx);
  const current = parseDeviceList(fromBase64(trust.listBytes));
  const list = { ...current, listVersion: trust.listVersion + 1, issuedAt: nowOf(ctx), devices: current.devices.filter((d) => d.id !== secrets.deviceId) };
  await ctx.api.leave(signList(seed, list));
  await forget(ctx);
}

/** Forgets the account on this device; local data stays. */
export async function forget(ctx: V2Context) {
  await ctx.secrets.clearDevice();
  await ctx.secrets.admin.clear();
  ctx.api.forget();
  clearV2(ctx.db);
  notifyChange();
}

// ---------------------------------------------------------------------------
// Rotation (4.5)

/** A new key version: pull everything first (so the cutoff is after every
 * record under the old key), then one request. Retries on seq_changed with
 * a fresh pull; on key_changed another device rotated first, and its keys
 * are adopted instead. Returns the new recovery key if one was made.
 *
 * A plain renewal is the one step that may start from an expired device
 * list: it signs the fresh one (#81). A new recovery key still needs a
 * fresh list first. */
export async function rotate(ctx: V2Context, opts: { newRecoveryKey?: boolean; reason?: string } = {}): Promise<{ recoveryKey: string | null }> {
  const secrets = await requireSecrets(ctx);
  const allowExpired = !opts.newRecoveryKey;
  if (allowExpired) {
    // Catch up with the account's keys before opening the seed. If another
    // device renewed them meanwhile, there's nothing to do, unless that was
    // so long ago that its list has expired too: then this device renews,
    // with the newer seed.
    const from = requireTrust(ctx).keyVersion;
    await adoptKeys(ctx, secrets, await ctx.api.keys(from), { allowExpired });
    const trust = requireTrust(ctx);
    if (trust.keyVersion > from && deviceListFreshness(parseDeviceList(fromBase64(trust.listBytes)), nowOf(ctx)) === "ok") return { recoveryKey: null };
  }
  const seed = await requireSeed(ctx, secrets, opts.reason ?? "Renew your sync keys");
  return rotateWithSeed(ctx, secrets, seed, { ...opts, allowExpired });
}

async function rotateWithSeed(
  ctx: V2Context,
  secrets: DeviceKeys,
  seed: Uint8Array,
  opts: { newRecoveryKey?: boolean; allowExpired?: boolean },
): Promise<{ recoveryKey: string | null }> {
  for (let attempt = 1; ; attempt++) {
    await adoptKeys(ctx, secrets, await ctx.api.keys(requireTrust(ctx).keyVersion), { allowExpired: opts.allowExpired });
    const trust = requireTrust(ctx);
    if (!seedMatchesAccount(seed, fromBase64(trust.accountPub))) {
      // Another device rotated meanwhile: the old seed is no longer the key.
      return { recoveryKey: null };
    }
    const pulled = await pullAll(ctx, secrets);
    if (pulled.gap || pulled.expired || !pulled.page || getCursor(ctx.db) !== pulled.page.seq) throw new Error("This device isn't caught up yet. Sync, then try again.");
    const bundle = pulled.bundle;
    // The transition commits to the state at the seq it rotates at (4.12).
    const seq = pulled.page.seq;
    const oldStateDigest = stateKnown(ctx.db) ? getDigest(ctx.db) : null;
    const cutoffHlc = rotationCutoff(ctx.db, nowOf(ctx));
    const nextAccount = newSignKey();
    const current = parseDeviceList(fromBase64(requireTrust(ctx).listBytes));
    const listVersion = requireTrust(ctx).listVersion + 1;
    const transitionBytes = encodeTransition({ fromVersion: bundle.keyVersion, toVersion: bundle.keyVersion + 1, newPub: nextAccount.pub, listVersion, cutoffHlc, seq, oldStateDigest });
    const head = chainNext(fromBase64(trust.chainHeads[trust.keyVersion]), transitionBytes);
    let recoveryKey: Uint8Array | null = null;
    let recovery: { pub: Uint8Array; auth: Uint8Array } | null = null;
    if (opts.newRecoveryKey) {
      recoveryKey = randomBytes(32);
      const r = recoveryKeys(recoveryKey);
      recovery = { pub: r.box.pub, auth: r.auth };
    }
    const nextBundle = rotateBundle(bundle, { dataKey: randomBytes(32), cutoffHlc, chainHead: head, recoveryPub: recovery?.pub, recoveryAuth: recovery?.auth });
    const nextBytes = encodeBundle(nextBundle);
    const bundleSig = signEd25519(nextAccount.seed, bundleSigMessage(nextBytes));
    const list: DeviceList = { ...current, listVersion, keyVersion: nextBundle.keyVersion, issuedAt: nowOf(ctx) };
    const signed = signList(nextAccount.seed, list);
    const envelopes = list.devices.map((d) => ({ d, env: makeEnvelope(d, nextBundle.keyVersion, nextBytes, bundleSig, nextAccount.seed) }));
    try {
      await ctx.api.rotate({
        fromVersion: bundle.keyVersion,
        pulledSeq: seq,
        transitionBytes: toBase64(transitionBytes),
        transition: toBase64(signEd25519(seed, transitionBytes)),
        accountPublicKey: toBase64(nextAccount.pub),
        ...signed,
        envelopes: envelopes.map(({ d, env }) => ({ deviceId: d.id, data: toBase64(env.data), seed: toBase64(env.seed) })),
        wrappedRecovery: toBase64(wrapRecoveryBundle(nextBundle, nextBytes, nextAccount.seed)),
        newRecoveryKey: !!opts.newRecoveryKey,
      });
    } catch (e) {
      if (e instanceof SyncV2Error && e.code === "seq_changed" && attempt < ROTATE_ATTEMPTS) continue;
      if (e instanceof SyncV2Error && e.code === "key_changed") {
        await adoptKeys(ctx, secrets, await ctx.api.keys(requireTrust(ctx).keyVersion));
        return { recoveryKey: null };
      }
      throw e;
    }
    noteOwnRotation(ctx.db, bundle.keyVersion, seq);
    checkpoint(ctx.db, seq);
    const own = envelopes.find(({ d }) => d.id === secrets.deviceId)!;
    await storeBundle(ctx, secrets, nextBytes);
    setSealedSeed(ctx.db, { keyVersion: nextBundle.keyVersion, sealed: toBase64(own.env.seed) });
    setTrust(ctx.db, {
      ...withList({ ...trust, accountPub: toBase64(nextAccount.pub), keyVersion: nextBundle.keyVersion, chainHeads: { ...trust.chainHeads, [nextBundle.keyVersion]: toBase64(head) } }, signed, list),
    });
    stopWaitingIfAlone(ctx.db);
    await postHead(ctx, secrets);
    notifyChange();
    return { recoveryKey: recoveryKey ? formatRecoveryKey(recoveryKey) : null };
  }
}

/** Why this device should rotate now, if at all: a pending rotation (a
 * removal, a leave, a recovery), or a key version 30 days old (4.5). */
export function rotationDue(state: { needsRotation: boolean; keyCreatedAt: number }, nowMs: number): "needs_rotation" | "monthly" | null {
  if (state.needsRotation) return "needs_rotation";
  if (nowMs - state.keyCreatedAt >= 30 * 24 * 3_600_000) return "monthly";
  return null;
}

/** A new recovery key, as a rotation with nothing removed. */
export const newRecoveryKey = (ctx: V2Context) => rotate(ctx, { newRecoveryKey: true, reason: "Make a new recovery key" });

// ---------------------------------------------------------------------------
// Recovery (4.6)

export async function startRecovery(ctx: V2Context, email: string) {
  await ctx.api.recover(normalizeEmail(email));
}

/** Email code plus recovery key: checks the wrap's MAC before opening it,
 * the seed against the account key, then joins (by default logging every
 * other device out) and, in that case, rotates once caught up. With the
 * others kept, one of them is asked for whatever the relay has already
 * deleted: this is also how a second browser is added without a phone (#77).
 * `replaces`: this device's old id, if it lost its keys. That entry goes
 * even when the others are kept: nobody can answer for it. */
export async function finishRecovery(
  ctx: V2Context,
  emailInput: string,
  code: string,
  recoveryKeyText: string,
  opts: { logOutOthers?: boolean; replaces?: string | null } = {},
) {
  const email = normalizeEmail(emailInput);
  const recoveryKey = parseRecoveryKey(recoveryKeyText);
  if (!recoveryKey) throw new Error("That doesn't look like a recovery key. Check it and try again.");
  const conf = await ctx.api.recoverConfirm(email, code.trim());
  const accountPub = fromBase64(conf.accountPublicKey);
  const opened = openRecoveryBundle(recoveryKey, fromBase64(conf.wrappedRecovery), conf.keyVersion, accountPub);
  if (!opened) throw new Error("That recovery key doesn't open this account.");
  const listBytes = fromBase64(conf.listBytes);
  if (!verifyEd25519(fromBase64(conf.listSig), deviceListSigMessage(listBytes), accountPub)) throw new Error("The account's device list doesn't check out.");
  const current = parseDeviceList(listBytes);
  const kept = (opts.logOutOthers ?? true) ? [] : current.devices.filter((d) => d.id !== opts.replaces);
  // The server takes a recovery that removes every other device or none, so
  // an old entry beside kept devices goes in a second step, below.
  const alone = kept.length === 0;
  if (!alone && current.devices.length >= SYNC_V2_LIMITS.maxDevices) {
    throw new Error(`This account already has ${SYNC_V2_LIMITS.maxDevices} devices. Log one out in Linked devices first.`);
  }
  const { secrets, entry } = await newIdentity(ctx);
  const list: DeviceList = { listVersion: current.listVersion + 1, keyVersion: conf.keyVersion, issuedAt: nowOf(ctx), devices: alone ? [entry] : [...current.devices, entry] };
  const signed = signList(opened.seed, list);
  const bundleSig = signEd25519(opened.seed, bundleSigMessage(opened.bundleBytes));
  const env = makeEnvelope(entry, conf.keyVersion, opened.bundleBytes, bundleSig, opened.seed);
  const res = await ctx.api.recoverFinish({ recoverToken: conf.recoverToken, ...signed, envelope: { data: toBase64(env.data), seed: toBase64(env.seed) } });
  const seen: Record<string, string> = {};
  for (const d of [...current.devices, entry]) seen[d.id] = toBase64(d.signPub);
  // Cursor 0: nothing was ever deleted, so the relay still has it all.
  const historyMissing = !alone && res.cursor > 0;
  await join(ctx, {
    secrets,
    account: { accountId: res.accountId, email },
    trust: { accountPub: conf.accountPublicKey, keyVersion: conf.keyVersion, listVersion: list.listVersion, ...signed, chainHeads: { [conf.keyVersion]: toBase64(opened.bundle.chainHead) }, seenDevices: seen },
    bundleBytes: opened.bundleBytes,
    sealedSeed: sealOwnSeed(entry.id, entry.adminPub, conf.keyVersion, opened.seed),
    keyVersion: conf.keyVersion,
    cursor: res.cursor,
    wantHandoff: historyMissing,
    firstCatchUp: true,
    awaitingHistory: historyMissing,
  });
  // Asked for now, so a device that opens before this one's first sync
  // answers. If it doesn't get through, every sync asks again.
  if (historyMissing) await ctx.api.requestHandoff().catch(() => {});
  // The seed was already in hand; the rotation needs no extra prompt.
  if (alone) await rotateWithSeed(ctx, secrets, opened.seed, {});
  else if (kept.length < current.devices.length) {
    // This device is in by now, so a failure here isn't one of joining. The
    // old entry can still be logged out in Linked devices, and a rotation
    // that didn't get through is made by the next sync.
    try {
      await removeFromList(ctx, secrets, opened.seed, [opts.replaces!]);
      await rotateWithSeed(ctx, secrets, opened.seed, {});
    } catch (e) {
      console.warn("Sync: couldn't finish replacing this device's old entry", e);
    }
  }
}

// ---------------------------------------------------------------------------
// Start over (4.7)

export async function requestStartOver(ctx: V2Context, email: string) {
  await ctx.api.startOver(normalizeEmail(email));
}

/** A start over either runs now (no server delay, or the delay elapsed) and
 * hands back the new recovery key, or it is scheduled: the server set a
 * cancellable delay (D6), and the device finishes it with
 * continueStartOver once `startOverAt` passes. */
export type StartOverResult = { scheduled: true; startOverAt: number } | { recoveryKey: string };

/** The state a scheduled start over keeps on this device until it can be
 * finished (D6). It holds the new-account material, so continueStartOver
 * can finalize and join without asking for a new email code. Kept in meta;
 * cleared when the start over completes or is cancelled. */
const PENDING_KEY = "v2_pending_start_over";
type PendingStartOver = {
  email: string;
  startOverAt: number;
  keyVersion: number;
  accountSeed: string;
  accountPub: string;
  recoveryKey: string;
  listBytes: string;
  listSig: string;
  bundleBytes: string;
  sealedSeed: string;
  chainHead: string;
  deviceId: string;
  signPub: string;
};

/** The pending start over this device is waiting out, if any (D6). */
export function pendingStartOver(ctx: V2Context): { startOverAt: number; email: string } | null {
  const raw = getMeta(ctx.db, PENDING_KEY);
  if (!raw) return null;
  const p = JSON.parse(raw) as PendingStartOver;
  return { startOverAt: p.startOverAt, email: p.email };
}

/** Erases the cloud copy, logs out every device and starts a new key chain
 * with this device alone. Local data stays and is uploaded again. A device
 * that lost everything doesn't know the account's key version: the server
 * names the next one once the code checks out, and this tries again. Under
 * a server delay (D6) it schedules instead, and returns when to come back. */
export async function finishStartOver(ctx: V2Context, emailInput: string, code: string): Promise<StartOverResult> {
  const email = normalizeEmail(emailInput);
  let keyVersion = (getMeta(ctx.db, "v2_trust") ? JSON.parse(getMeta(ctx.db, "v2_trust")!).keyVersion : 0) + 1;
  for (let attempt = 0; ; attempt++) {
    try {
      return await startOverAt(ctx, email, code, keyVersion);
    } catch (e) {
      const next = e instanceof SyncV2Error ? e.body.nextKeyVersion : undefined;
      if (attempt > 0 || typeof next !== "number") throw e;
      keyVersion = next;
    }
  }
}

async function startOverAt(ctx: V2Context, email: string, code: string, keyVersion: number): Promise<StartOverResult> {
  const { secrets, entry } = await newIdentity(ctx);
  const account = newSignKey();
  const recoveryKey = randomBytes(32);
  const recovery = recoveryKeys(recoveryKey);
  const head = chainStart(keyVersion, account.pub);
  const bundle: Bundle = { keyVersion, chainHead: head, recoveryPub: recovery.box.pub, recoveryAuth: recovery.auth, keyring: [{ version: keyVersion, cutoffHlc: null, dataKey: randomBytes(32) }] };
  const bundleBytes = encodeBundle(bundle);
  const env = makeEnvelope(entry, keyVersion, bundleBytes, signEd25519(account.seed, bundleSigMessage(bundleBytes)), account.seed);
  const list: DeviceList = { listVersion: 1, keyVersion, issuedAt: nowOf(ctx), devices: [entry] };
  const signed = signList(account.seed, list);
  const res = await ctx.api.startOverFinish({
    email,
    code: code.trim(),
    accountPublicKey: toBase64(account.pub),
    ...signed,
    wrappedRecovery: toBase64(wrapRecoveryBundle(bundle, bundleBytes, account.seed)),
    envelope: { data: toBase64(env.data), seed: toBase64(env.seed) },
  });
  if ("scheduled" in res) {
    // The server wants a cancellable delay (D6). Keep this device's keys and
    // the new-account material so continueStartOver can finish without a new
    // code, and let the owner's other devices cancel it meanwhile.
    await secrets.save();
    const pending: PendingStartOver = {
      email,
      startOverAt: res.startOverAt,
      keyVersion,
      accountSeed: toBase64(account.seed),
      accountPub: toBase64(account.pub),
      recoveryKey: toBase64(recoveryKey),
      listBytes: signed.listBytes,
      listSig: signed.listSig,
      bundleBytes: toBase64(bundleBytes),
      sealedSeed: toBase64(env.seed),
      chainHead: toBase64(head),
      deviceId: entry.id,
      signPub: toBase64(entry.signPub),
    };
    setMeta(ctx.db, PENDING_KEY, JSON.stringify(pending));
    return { scheduled: true, startOverAt: res.startOverAt };
  }
  // Linking again after a reset clears the old marks (4.7): join() does.
  setUntrusted(ctx.db, null);
  await join(ctx, {
    secrets,
    account: { accountId: res.accountId, email },
    trust: { accountPub: toBase64(account.pub), keyVersion, listVersion: 1, ...signed, chainHeads: { [keyVersion]: toBase64(head) }, seenDevices: { [entry.id]: toBase64(entry.signPub) } },
    bundleBytes,
    sealedSeed: env.seed,
    keyVersion,
    cursor: res.cursor,
    wantHandoff: false,
  });
  return { recoveryKey: formatRecoveryKey(recoveryKey) };
}

/** Finishes a scheduled start over (D6) once its delay has elapsed. Proves
 * this device holds the new account key by signing, then installs and
 * joins. Still waiting → when to come back; cancelled from a linked device
 * → throws start_over_cancelled and forgets the pending state. */
export async function continueStartOver(ctx: V2Context): Promise<StartOverResult> {
  const raw = getMeta(ctx.db, PENDING_KEY);
  if (!raw) throw new Error("There's no start over waiting on this device.");
  const p = JSON.parse(raw) as PendingStartOver;
  const accountSeed = fromBase64(p.accountSeed);
  const accountPub = fromBase64(p.accountPub);
  let res;
  try {
    res = await finalizeWithClock(ctx, accountPub, accountSeed);
  } catch (e) {
    if (e instanceof SyncV2Error && e.code === "start_over_cancelled") setMeta(ctx.db, PENDING_KEY, null);
    throw e;
  }
  if ("scheduled" in res) return { scheduled: true, startOverAt: res.startOverAt };

  const device = await ctx.secrets.getDevice();
  if (!device || device.deviceId !== p.deviceId) throw new Error("This device's sync keys are gone. Start over again.");
  const secrets: NewDevice = { ...device, save: async () => {} };
  setUntrusted(ctx.db, null);
  await join(ctx, {
    secrets,
    account: { accountId: res.accountId, email: p.email },
    trust: { accountPub: p.accountPub, keyVersion: p.keyVersion, listVersion: 1, listBytes: p.listBytes, listSig: p.listSig, chainHeads: { [p.keyVersion]: p.chainHead }, seenDevices: { [p.deviceId]: p.signPub } },
    bundleBytes: fromBase64(p.bundleBytes),
    sealedSeed: fromBase64(p.sealedSeed),
    keyVersion: p.keyVersion,
    cursor: res.cursor,
    wantHandoff: false,
  });
  setMeta(ctx.db, PENDING_KEY, null);
  return { recoveryKey: formatRecoveryKey(fromBase64(p.recoveryKey)) };
}

/** Signs and posts a finalize, retrying once on clock skew with the
 * server's time (the finalize endpoint is public, so it has no access to
 * the API's single-flight retry). */
async function finalizeWithClock(ctx: V2Context, accountPub: Uint8Array, accountSeed: Uint8Array) {
  for (let attempt = 0, offset = 0; ; attempt++) {
    const ts = nowOf(ctx) + offset;
    try {
      return await ctx.api.startOverFinalize({ accountPublicKey: toBase64(accountPub), ts, sig: toBase64(signEd25519(accountSeed, startOverFinalizeMessage(accountPub, ts))) });
    } catch (e) {
      if (attempt >= 1 || !(e instanceof SyncV2Error) || e.code !== "clock_skew" || typeof e.body.serverTime !== "number") throw e;
      offset = e.body.serverTime - nowOf(ctx);
    }
  }
}

/** A linked device cancels a scheduled start over (D6). */
export async function cancelPendingStartOver(ctx: V2Context) {
  await ctx.api.cancelStartOver();
}

/** Deletes the account and its relay data. Local data stays. */
export async function deleteCloudAccount(ctx: V2Context) {
  await ctx.api.deleteAccount();
  await forget(ctx);
}
