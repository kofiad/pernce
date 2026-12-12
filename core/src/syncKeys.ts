// SPDX-License-Identifier: AGPL-3.0-only
import { bytesEqual, compareBytes, concatBytes, fromBase64Url, isUuid, toBase64Url, utf8Encode, uuidToBytes } from "./bytes";
import { enc, EncReader, uuid } from "./enc";
import { ed25519PublicKeyProblem } from "./ed25519Checks";
import { isSyncHlc } from "./sync";
import { hkdfSha256, hmacSha256, sha256 } from "./sha256";
import { RELAY_LIMITS } from "./syncBatch";
import { STATE_DIGEST_BYTES } from "./syncDigest";

/** Sync v2 key formats (docs/sync-v2-plan.md 4.1 to 4.7): the signed
 * device list, key transitions and the chain head, the bundle and the
 * two-part envelope, the recovery wrap, linking, auth and head reports.
 *
 * Core only encodes, parses, hashes, MACs and derives. Signing, X25519 and
 * XChaCha20 live on the platforms (mobile/src/sync/keys.ts on @noble,
 * WebCrypto on the server), which call these functions for the exact bytes
 * to sign, verify, seal or open. */

export const SYNC_V2_LIMITS = {
  maxDevices: 8,
  linkTtlMs: 3 * 60_000,
  /** ±, for auth timestamps and list `issuedAt` */
  authSkewMs: 2 * 60_000,
  /** How far past the verifier's clock a transition's cutoff may be: a
   * cutoff covers records from devices whose clocks run ahead, up to the
   * drift bound on remote HLCs (RELAY_LIMITS.maxHlcDriftMs), plus the skew
   * between the rotating device and the verifier. */
  cutoffAheadMs: RELAY_LIMITS.maxHlcDriftMs + 2 * 60_000,
  listMaxAgeMs: 35 * 24 * 3_600_000,
  rotateAfterMs: 30 * 24 * 3_600_000,
  /** UTF-8 bytes of a device name, after trimming */
  deviceNameBytes: 64,
  recoverTokenMs: 10 * 60_000,
  /** keyring entries a bundle may hold: one per rotation */
  maxKeyring: 10_000,
} as const;

export const DEVICE_PLATFORMS = ["ios", "android", "web"] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export const KEY_BYTES = 32;
const SIG_BYTES = 64;

// ---------------------------------------------------------------------------
// Device list

export type DeviceEntry = {
  id: string;
  name: string;
  platform: DevicePlatform;
  /** Ed25519, authenticates to the server */
  signPub: Uint8Array;
  /** X25519, receives the data part of envelopes */
  boxPub: Uint8Array;
  /** X25519, receives the seed part; equals boxPub on the web */
  adminPub: Uint8Array;
  /** ms */
  addedAt: number;
};

export type DeviceList = {
  listVersion: number;
  keyVersion: number;
  /** ms, when the list was signed */
  issuedAt: number;
  devices: DeviceEntry[];
};

/** A device name as stored: trimmed, NFC, at most 64 UTF-8 bytes (cut at
 * a character boundary). */
export function normalizeDeviceName(name: string): string {
  let s = name.normalize("NFC").trim();
  while (utf8Encode(s).length > SYNC_V2_LIMITS.deviceNameBytes) s = [...s].slice(0, -1).join("").trimEnd();
  return s;
}

function checkEntry(d: DeviceEntry, checkKeys = true): void {
  if (!isUuid(d.id)) throw new Error("Device id isn't a lower-case UUID");
  if (!d.name || normalizeDeviceName(d.name) !== d.name) throw new Error("Device name isn't normalized");
  if (!DEVICE_PLATFORMS.includes(d.platform)) throw new Error(`Unknown platform "${d.platform}"`);
  const problem = checkKeys ? ed25519PublicKeyProblem(d.signPub) : d.signPub.length === KEY_BYTES ? null : "length";
  if (problem) throw new Error(`Device signing key rejected (${problem})`);
  if (d.boxPub.length !== KEY_BYTES || d.adminPub.length !== KEY_BYTES) throw new Error("Device box keys are 32 bytes");
  if (!Number.isSafeInteger(d.addedAt) || d.addedAt < 0) throw new Error("Bad addedAt");
}

/** listBytes. Sorts the devices by id; throws on anything a parser would
 * reject (bad keys, names, duplicates, more than 8 devices). */
export function encodeDeviceList(list: DeviceList): Uint8Array {
  const devices = [...list.devices].sort((a, b) => compareBytes(uuidToBytes(a.id), uuidToBytes(b.id)));
  checkList({ ...list, devices }, true);
  return encodeSorted(list, devices);
}

function checkList(list: DeviceList, checkKeys: boolean): void {
  if (list.devices.length > SYNC_V2_LIMITS.maxDevices) throw new Error("Too many devices");
  if (list.listVersion < 1 || list.keyVersion < 1) throw new Error("Versions start at 1");
  list.devices.forEach((d, i) => {
    checkEntry(d, checkKeys);
    if (i > 0 && list.devices[i - 1].id === d.id) throw new Error("Duplicate device id");
  });
}

function encodeSorted(list: DeviceList, devices: DeviceEntry[]): Uint8Array {
  return enc(
    "pernce-devices-v1",
    list.listVersion,
    list.keyVersion,
    list.issuedAt,
    devices.length,
    ...devices.flatMap((d) => [uuid(d.id), d.name, d.platform, d.signPub, d.boxPub, d.adminPub, d.addedAt]),
  );
}

/** Strict: the bytes must be exactly what encodeDeviceList makes.
 * `checkKeys: false` skips the curve checks on the signing keys, for a
 * list the caller accepted (and checked) before, such as the one the
 * server stored; everything else is still checked. */
export function parseDeviceList(bytes: Uint8Array, options: { checkKeys?: boolean } = {}): DeviceList {
  const r = new EncReader(bytes, "pernce-devices-v1");
  const listVersion = r.u64();
  const keyVersion = r.u64();
  const issuedAt = r.u64();
  const n = r.count(SYNC_V2_LIMITS.maxDevices);
  const devices: DeviceEntry[] = [];
  for (let i = 0; i < n; i++) {
    devices.push({
      id: r.uuid(),
      name: r.string(),
      platform: r.string() as DevicePlatform,
      signPub: r.fixed(KEY_BYTES),
      boxPub: r.fixed(KEY_BYTES),
      adminPub: r.fixed(KEY_BYTES),
      addedAt: r.u64(),
    });
  }
  r.end();
  const list = { listVersion, keyVersion, issuedAt, devices };
  checkList(list, options.checkKeys ?? true);
  for (let i = 1; i < devices.length; i++) {
    if (compareBytes(uuidToBytes(devices[i - 1].id), uuidToBytes(devices[i].id)) >= 0) throw new Error("Device list isn't in canonical form");
  }
  if (!bytesEqual(encodeSorted(list, devices), bytes)) throw new Error("Device list isn't in canonical form");
  return list;
}

/** What `accountSign` signs for a list. */
export const deviceListSigMessage = (listBytes: Uint8Array) => enc("pernce-devices-sig-v1", sha256(listBytes));

export type ListFreshness = "ok" | "expired" | "future";

/** A list older than 35 days is expired; one dated beyond the device's
 * clock plus the auth skew is from the future. */
export function deviceListFreshness(list: DeviceList, nowMs: number): ListFreshness {
  if (list.issuedAt > nowMs + SYNC_V2_LIMITS.authSkewMs) return "future";
  if (nowMs - list.issuedAt > SYNC_V2_LIMITS.listMaxAgeMs) return "expired";
  return "ok";
}

export function sameDeviceEntry(a: DeviceEntry, b: DeviceEntry): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.platform === b.platform &&
    bytesEqual(a.signPub, b.signPub) &&
    bytesEqual(a.boxPub, b.boxPub) &&
    bytesEqual(a.adminPub, b.adminPub) &&
    a.addedAt === b.addedAt
  );
}

export type ListChange = { added: DeviceEntry[]; removed: DeviceEntry[]; changed: string[] };

/** How `next` differs from `current`, device by device. `changed` lists
 * ids present in both whose entries differ, which no list rule allows. */
export function diffDeviceLists(current: DeviceList, next: DeviceList): ListChange {
  const before = new Map(current.devices.map((d) => [d.id, d]));
  const after = new Map(next.devices.map((d) => [d.id, d]));
  return {
    added: next.devices.filter((d) => !before.has(d.id)),
    removed: current.devices.filter((d) => !after.has(d.id)),
    changed: next.devices.filter((d) => before.has(d.id) && !sameDeviceEntry(before.get(d.id)!, d)).map((d) => d.id),
  };
}

// ---------------------------------------------------------------------------
// Key transitions and the chain head

export type KeyTransition = {
  fromVersion: number;
  toVersion: number;
  /** accountSign of toVersion */
  newPub: Uint8Array;
  listVersion: number;
  /** every record under fromVersion or older has an HLC at or below it */
  cutoffHlc: string;
  /** the relay seq the rotating device had applied: the last batch under
   * fromVersion (the server refuses a rotation unless it is the account's
   * seq, and any later batch is under toVersion) */
  seq: number;
  /** the state digest (syncDigest.ts) of everything up to `seq`, which
   * every device that applied that prefix recomputes and compares (4.12);
   * null (an empty field) if the rotating device doesn't hold the whole
   * stream (it joined by recovery after batches were pruned) */
  oldStateDigest: Uint8Array | null;
};

export function encodeTransition(t: KeyTransition): Uint8Array {
  if (t.toVersion !== t.fromVersion + 1 || t.fromVersion < 1) throw new Error("A transition goes up one version");
  const problem = ed25519PublicKeyProblem(t.newPub);
  if (problem) throw new Error(`Transition key rejected (${problem})`);
  if (!isSyncHlc(t.cutoffHlc)) throw new Error("Bad cutoff HLC");
  if (t.oldStateDigest !== null && t.oldStateDigest.length !== STATE_DIGEST_BYTES) throw new Error("Bad old state digest");
  return enc("pernce-rotate-v2", t.fromVersion, t.toVersion, t.newPub, t.listVersion, t.cutoffHlc, t.seq, t.oldStateDigest);
}

export function parseTransition(bytes: Uint8Array): KeyTransition {
  const r = new EncReader(bytes, "pernce-rotate-v2");
  const t = {
    fromVersion: r.u64(),
    toVersion: r.u64(),
    newPub: r.fixed(KEY_BYTES),
    listVersion: r.u64(),
    cutoffHlc: r.string(),
    seq: r.u64(),
    oldStateDigest: r.bytesField() as Uint8Array | null,
  };
  if (t.oldStateDigest!.length === 0) t.oldStateDigest = null;
  else if (t.oldStateDigest!.length !== STATE_DIGEST_BYTES) throw new Error("Bad old state digest");
  r.end();
  if (!bytesEqual(encodeTransition(t), bytes)) throw new Error("Transition isn't in canonical form");
  return t;
}

/** chainHead_s for the account's first key version s (1, or the version
 * after a start over). */
export const chainStart = (startVersion: number, accountPub: Uint8Array) => sha256(enc("pernce-chain-v1", startVersion, accountPub));

/** chainHead_v = SHA-256(enc("pernce-chain-v1", chainHead_{v-1}, transitionBytes)) */
export const chainNext = (prevHead: Uint8Array, transitionBytes: Uint8Array) => sha256(enc("pernce-chain-v1", prevHead, transitionBytes));

export type SignedTransition = { transitionBytes: Uint8Array; sig: Uint8Array };

/** Ed25519 verification as the platform does it (zip215: false on
 * @noble/curves). */
export type Ed25519Verify = (sig: Uint8Array, message: Uint8Array, publicKey: Uint8Array) => boolean;

export type ChainState = { keyVersion: number; accountPub: Uint8Array; chainHead: Uint8Array };

export type VerifiedStep = { transition: KeyTransition; chainHead: Uint8Array };

/** Follows signed transitions from a state the device already trusts.
 * Each must start at the current version, be signed by the current
 * account key, and have a cutoff no later than `nowMs` plus
 * `cutoffAheadMs`. Throws on the first one that doesn't check out. */
export function verifyTransitions(from: ChainState, signed: SignedTransition[], verify: Ed25519Verify, nowMs: number): { state: ChainState; steps: VerifiedStep[] } {
  let state = from;
  const steps: VerifiedStep[] = [];
  for (const s of signed) {
    const t = parseTransition(s.transitionBytes);
    if (t.fromVersion !== state.keyVersion) throw new Error(`Transition from version ${t.fromVersion}, expected ${state.keyVersion}`);
    if (s.sig.length !== SIG_BYTES || !verify(s.sig, s.transitionBytes, state.accountPub)) throw new Error(`Transition to version ${t.toVersion} isn't signed by the account key`);
    if (hlcWall(t.cutoffHlc) > nowMs + SYNC_V2_LIMITS.cutoffAheadMs) throw new Error(`Transition to version ${t.toVersion} has a cutoff in the future`);
    const chainHead = chainNext(state.chainHead, s.transitionBytes);
    state = { keyVersion: t.toVersion, accountPub: t.newPub, chainHead };
    steps.push({ transition: t, chainHead });
  }
  return { state, steps };
}

const hlcWall = (hlc: string) => Number(hlc.slice(0, 13));

// ---------------------------------------------------------------------------
// Bundle: the keyring, the chain head and the recovery public values

export type KeyringEntry = {
  version: number;
  /** null for the current version */
  cutoffHlc: string | null;
  dataKey: Uint8Array;
};

export type Bundle = {
  keyVersion: number;
  chainHead: Uint8Array;
  recoveryPub: Uint8Array;
  recoveryAuth: Uint8Array;
  /** by version, ascending; the last one is keyVersion */
  keyring: KeyringEntry[];
};

function checkBundle(b: Bundle): void {
  if (b.chainHead.length !== 32 || b.recoveryPub.length !== KEY_BYTES || b.recoveryAuth.length !== 32) throw new Error("Bad bundle key sizes");
  if (b.keyring.length === 0 || b.keyring.length > SYNC_V2_LIMITS.maxKeyring) throw new Error("Bad keyring size");
  b.keyring.forEach((k, i) => {
    if (k.dataKey.length !== KEY_BYTES) throw new Error("Data keys are 32 bytes");
    if (i > 0 && k.version !== b.keyring[i - 1].version + 1) throw new Error("Keyring versions must be consecutive");
    const last = i === b.keyring.length - 1;
    if (last ? k.cutoffHlc !== null : k.cutoffHlc === null || !isSyncHlc(k.cutoffHlc)) throw new Error("Keyring cutoffs: every version but the current one has one");
  });
  if (b.keyring[b.keyring.length - 1].version !== b.keyVersion) throw new Error("Keyring doesn't end at the bundle's key version");
}

export function encodeBundle(b: Bundle): Uint8Array {
  checkBundle(b);
  return enc(
    "pernce-bundle-v1",
    b.keyVersion,
    b.chainHead,
    b.recoveryPub,
    b.recoveryAuth,
    b.keyring.length,
    ...b.keyring.flatMap((k) => [k.version, k.cutoffHlc, k.dataKey]),
  );
}

export function parseBundle(bytes: Uint8Array): Bundle {
  const r = new EncReader(bytes, "pernce-bundle-v1");
  const keyVersion = r.u64();
  const chainHead = r.fixed(32);
  const recoveryPub = r.fixed(KEY_BYTES);
  const recoveryAuth = r.fixed(32);
  const n = r.count(SYNC_V2_LIMITS.maxKeyring);
  const keyring: KeyringEntry[] = [];
  for (let i = 0; i < n; i++) keyring.push({ version: r.u64(), cutoffHlc: r.optionalString(), dataKey: r.fixed(KEY_BYTES) });
  r.end();
  const b = { keyVersion, chainHead, recoveryPub, recoveryAuth, keyring };
  if (!bytesEqual(encodeBundle(b), bytes)) throw new Error("Bundle isn't in canonical form");
  return b;
}

/** The bundle after a rotation to keyVersion + 1: the old current version
 * gets its cutoff, and the new key is added. */
export function rotateBundle(b: Bundle, next: { dataKey: Uint8Array; cutoffHlc: string; chainHead: Uint8Array; recoveryPub?: Uint8Array; recoveryAuth?: Uint8Array }): Bundle {
  const keyring = b.keyring.map((k) => (k.version === b.keyVersion ? { ...k, cutoffHlc: next.cutoffHlc } : k));
  keyring.push({ version: b.keyVersion + 1, cutoffHlc: null, dataKey: next.dataKey });
  return {
    keyVersion: b.keyVersion + 1,
    chainHead: next.chainHead,
    recoveryPub: next.recoveryPub ?? b.recoveryPub,
    recoveryAuth: next.recoveryAuth ?? b.recoveryAuth,
    keyring,
  };
}

/** What `accountSign` signs for a bundle. */
export const bundleSigMessage = (bundleBytes: Uint8Array) => enc("pernce-bundle-sig-v1", sha256(bundleBytes));

/** The checks a device makes on a bundle it adopts after following the
 * transitions (4.5 step 2), apart from the signature: it extends the old
 * keyring, its cutoffs match the transitions, and its chain head matches
 * the one the device computed. */
export function checkAdoptedBundle(next: Bundle, old: Bundle, steps: VerifiedStep[]): void {
  const last = steps[steps.length - 1];
  if (!last || next.keyVersion !== last.transition.toVersion) throw new Error("Bundle isn't at the expected key version");
  if (!bytesEqual(next.chainHead, last.chainHead)) throw new Error("Bundle's chain head doesn't match the transitions");
  for (const k of old.keyring) {
    const n = next.keyring.find((e) => e.version === k.version);
    if (!n || !bytesEqual(n.dataKey, k.dataKey)) throw new Error(`Bundle drops or changes key version ${k.version}`);
  }
  for (const s of steps) {
    const n = next.keyring.find((e) => e.version === s.transition.fromVersion);
    if (!n || n.cutoffHlc !== s.transition.cutoffHlc) throw new Error(`Bundle's cutoff for version ${s.transition.fromVersion} doesn't match its transition`);
  }
}

// ---------------------------------------------------------------------------
// Envelopes, sealTo and the at-rest bundle

export const envelopeDataPlaintext = (bundleBytes: Uint8Array, bundleSig: Uint8Array) => enc("pernce-envelope-data-v1", bundleBytes, bundleSig);

export function parseEnvelopeData(bytes: Uint8Array): { bundleBytes: Uint8Array; bundleSig: Uint8Array } {
  const r = new EncReader(bytes, "pernce-envelope-data-v1");
  const out = { bundleBytes: r.bytesField(), bundleSig: r.fixed(SIG_BYTES) };
  r.end();
  return out;
}

export const envelopeDataAad = (deviceId: string, keyVersion: number) => enc("pernce-envelope-v1", uuid(deviceId), keyVersion);
export const envelopeSeedAad = (deviceId: string, keyVersion: number) => enc("pernce-envelope-seed-v1", uuid(deviceId), keyVersion);

/** sealTo's key: HKDF-SHA256(ikm ss, salt E || recipientPub, info "pernce-seal-v1"). */
export const sealToKey = (sharedSecret: Uint8Array, ephemeralPub: Uint8Array, recipientPub: Uint8Array) =>
  hkdfSha256(sharedSecret, concatBytes(ephemeralPub, recipientPub), utf8Encode("pernce-seal-v1"), 32);

export const BUNDLE_AT_REST_AAD = utf8Encode("pernce-bundle-at-rest-v1");

// ---------------------------------------------------------------------------
// Recovery

/** recoveryBox's X25519 private key and recoveryAuth, from the 32-byte
 * recovery key. */
export function recoveryDerivations(recoveryKey: Uint8Array): { boxSecret: Uint8Array; auth: Uint8Array } {
  if (recoveryKey.length !== 32) throw new Error("A recovery key is 32 bytes");
  return {
    boxSecret: hkdfSha256(recoveryKey, new Uint8Array(0), utf8Encode("pernce-recovery-box-v1"), 32),
    auth: hkdfSha256(recoveryKey, new Uint8Array(0), utf8Encode("pernce-recovery-auth-v1"), 32),
  };
}

export const recoveryPlaintext = (bundleBytes: Uint8Array, seed: Uint8Array) => enc("pernce-recovery-bundle-v1", bundleBytes, seed);

export function parseRecoveryPlaintext(bytes: Uint8Array): { bundleBytes: Uint8Array; seed: Uint8Array } {
  const r = new EncReader(bytes, "pernce-recovery-bundle-v1");
  const out = { bundleBytes: r.bytesField(), seed: r.fixed(32) };
  r.end();
  return out;
}

export const recoveryAad = (keyVersion: number) => enc("pernce-recovery-v1", keyVersion);

/** wrappedRecovery = c || HMAC-SHA256(recoveryAuth, c) */
export const wrapRecovery = (recoveryAuth: Uint8Array, sealed: Uint8Array) => concatBytes(sealed, hmacSha256(recoveryAuth, sealed));

/** The sealed part, or null if the MAC doesn't check out (checked before
 * anything is opened: anyone can seal to recoveryPub). */
export function unwrapRecovery(recoveryAuth: Uint8Array, wrapped: Uint8Array): Uint8Array | null {
  if (wrapped.length < 32) return null;
  const sealed = wrapped.subarray(0, wrapped.length - 32);
  return bytesEqual(hmacSha256(recoveryAuth, sealed), wrapped.subarray(wrapped.length - 32)) ? sealed : null;
}

// ---------------------------------------------------------------------------
// Linking (4.4)

export type LinkRequest = {
  deviceId: string;
  name: string;
  platform: DevicePlatform;
  signPub: Uint8Array;
  boxPub: Uint8Array;
  adminPub: Uint8Array;
  /** an old entry of this device to remove in the same list */
  replaces: string | null;
};

const linkRequestFields = (linkId: Uint8Array, q: LinkRequest) =>
  [linkId, uuid(q.deviceId), q.name, q.platform, q.signPub, q.boxPub, q.adminPub, q.replaces ? uuid(q.replaces) : null] as const;

export function checkLinkRequest(q: LinkRequest): void {
  checkEntry({ ...q, id: q.deviceId, addedAt: 0 });
  if (q.replaces !== null && (!isUuid(q.replaces) || q.replaces === q.deviceId)) throw new Error("Bad replaces id");
}

export const LINK_ID_BYTES = 16;
export const LINK_SECRET_BYTES = 32;

/** mac = HMAC(k, enc("pernce-link-req-v1", linkId, req)) */
export const linkRequestMac = (k: Uint8Array, linkId: Uint8Array, q: LinkRequest) => hmacSha256(k, enc("pernce-link-req-v1", ...linkRequestFields(linkId, q)));

export type LinkApproval = {
  accountPub: Uint8Array;
  listBytes: Uint8Array;
  envelopeData: Uint8Array;
  envelopeSeed: Uint8Array;
};

/** tag = HMAC(k, enc("pernce-link-ok-v1", linkId, signPub, boxPub, adminPub,
 * accountPublicKey, listBytes', SHA-256(env.data), SHA-256(env.seed))) */
export const linkApprovalTag = (k: Uint8Array, linkId: Uint8Array, q: LinkRequest, a: LinkApproval) =>
  hmacSha256(k, enc("pernce-link-ok-v1", linkId, q.signPub, q.boxPub, q.adminPub, a.accountPub, a.listBytes, sha256(a.envelopeData), sha256(a.envelopeSeed)));

/** The 6-digit matching code both devices show in mode 2. */
export function linkMatchingCode(k: Uint8Array, linkId: Uint8Array, q: LinkRequest): string {
  const mac = hmacSha256(k, enc("pernce-link-sas-v1", ...linkRequestFields(linkId, q)));
  const n = ((mac[0] << 24) >>> 0) + (mac[1] << 16) + (mac[2] << 8) + mac[3];
  return String(n % 1_000_000).padStart(6, "0");
}

export type LinkQr = { origin: string; linkId: Uint8Array; k: Uint8Array };

export function formatLinkQr(q: LinkQr): string {
  return `pernce-link:?v=1&o=${toBase64Url(utf8Encode(q.origin))}&l=${toBase64Url(q.linkId)}&k=${toBase64Url(q.k)}`;
}

/** Null if it isn't a Pernce link code of a version this build reads. */
export function parseLinkQr(text: string): LinkQr | null {
  const m = /^pernce-link:\?v=1&o=([A-Za-z0-9_-]+)&l=([A-Za-z0-9_-]+)&k=([A-Za-z0-9_-]+)$/.exec(text.trim());
  if (!m) return null;
  try {
    const originBytes = fromBase64Url(m[1]);
    let origin = "";
    for (const b of originBytes) {
      if (b < 0x21 || b > 0x7e) return null;
      origin += String.fromCharCode(b);
    }
    const linkId = fromBase64Url(m[2]);
    const k = fromBase64Url(m[3]);
    if (linkId.length !== LINK_ID_BYTES || k.length !== LINK_SECRET_BYTES || !/^https?:\/\/[^/]+$/.test(origin)) return null;
    return { origin, linkId, k };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Auth, account deletion and head reports

/** What a device signs for POST /token. `audience` is the server's public
 * origin (SYNC_PUBLIC_ORIGIN). */
export const authMessage = (audience: string, deviceId: string, ts: number) => enc("pernce-auth-v1", audience, uuid(deviceId), ts);

export const deleteAccountMessage = (audience: string, deviceId: string, ts: number) => enc("pernce-delete-account-v1", audience, uuid(deviceId), ts);

/** What the recovering device signs for POST /start-over/finalize, to
 * prove it holds the new account key behind a scheduled start over (D6,
 * 4.7). It carries no audience: the device isn't in any account yet, and
 * the signature is verified against the pending account's own key. */
export const startOverFinalizeMessage = (accountPub: Uint8Array, ts: number) => enc("pernce-start-over-finalize-v1", accountPub, ts);

/** A head report (4.5, 4.12): the device's chain head for its key version,
 * and its state digest at the relay seq it had applied. `appliedSeq` 0
 * with the empty digest claims nothing about the state (a device that
 * joined without the whole stream, until a handoff gives it one). */
export type HeadReport = { deviceId: string; keyVersion: number; chainHead: Uint8Array; appliedSeq: number; stateDigest: Uint8Array };

export function headReportMessage(h: HeadReport): Uint8Array {
  if (h.chainHead.length !== 32 || h.stateDigest.length !== STATE_DIGEST_BYTES) throw new Error("Bad head report sizes");
  return enc("pernce-head-v2", uuid(h.deviceId), h.keyVersion, h.chainHead, h.appliedSeq, h.stateDigest);
}
