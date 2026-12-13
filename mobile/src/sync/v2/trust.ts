// SPDX-License-Identifier: AGPL-3.0-only
import {
  bundleSigMessage,
  bytesEqual,
  checkAdoptedBundle,
  deviceListFreshness,
  deviceListSigMessage,
  fromBase64,
  envelopeDataAad,
  headReportMessage,
  parseBundle,
  parseDeviceList,
  toBase64,
  verifyTransitions,
  type Bundle,
  type DeviceList,
  type HeadReportWire,
  type KeysResponse,
  type SignedListWire,
} from "@pernce/core";
import { nowOf, type DeviceKeys, type V2Context } from "./context";
import { checkEnvelopeData, verifyEd25519 } from "../keys";
import { noteTransitions } from "./digest";
import {
  getCursor,
  getSealedBundle,
  getTrust,
  setSealedBundle,
  setSealedSeed,
  setTrust,
  setUntrusted,
  setV2State,
  type Trust,
  type Untrusted,
} from "./store";

/** Everything the device checks before it believes the server
 * (docs/sync-v2-plan.md 4.1, 4.5): the transition chain from the key it
 * already trusts, bundleSig, the keyring and cutoffs, list signatures and
 * versions (no rollback), list expiry, and head reports from every device
 * it has ever seen. A failure stops sync in `keys_untrusted` (or
 * `keys_expired`) and pushes nothing. */

export class KeysUntrusted extends Error {
  constructor(readonly why: Untrusted) {
    super(why.kind === "fork" ? "Another device disagrees about the account's keys." : "The server sent keys that don't check out.");
  }
}

export class KeysExpired extends Error {
  constructor() {
    super("Your sync keys are more than 35 days old. Renew them to keep syncing.");
  }
}

export class DeviceOut extends Error {
  constructor(readonly reason: "removed" | "account_reset") {
    super(reason === "removed" ? "This device was logged out from another device." : "The cloud copy was reset. Link this device again.");
  }
}

/** Stops sync in keys_untrusted, remembering why for the screen. */
export function untrusted(ctx: V2Context, why: Untrusted): never {
  setUntrusted(ctx.db, why);
  setV2State(ctx.db, "keys_untrusted");
  throw new KeysUntrusted(why);
}

export function requireTrust(ctx: V2Context): Trust {
  const t = getTrust(ctx.db);
  if (!t) throw new Error("This device isn't linked.");
  return t;
}

export async function loadBundle(ctx: V2Context, device: DeviceKeys): Promise<Bundle> {
  const sealed = getSealedBundle(ctx.db);
  const plain = sealed && (await device.openAtRest(sealed));
  let bundle: Bundle | null = null;
  try {
    bundle = plain ? parseBundle(plain) : null;
  } catch {
    bundle = null;
  }
  if (!bundle) throw new Error("This device's keys are damaged. Link it again.");
  return bundle;
}

export async function storeBundle(ctx: V2Context, device: DeviceKeys, bundleBytes: Uint8Array) {
  setSealedBundle(ctx.db, await device.sealAtRest(bundleBytes));
}

/** Checks a signed list under `accountPub`: signature, freshness, and no
 * rollback against what this device accepted. Returns the list.
 * `allowExpired` is only for renewing the keys, which replaces the list
 * (4.5); every other check still applies. */
export function checkList(
  ctx: V2Context,
  wire: SignedListWire,
  accountPub: Uint8Array,
  trust: Trust | null,
  opts: { allowSame?: boolean; allowExpired?: boolean } = {},
): DeviceList {
  const bytes = fromBase64(wire.listBytes);
  let list: DeviceList;
  try {
    list = parseDeviceList(bytes);
  } catch (e) {
    return untrusted(ctx, { kind: "keys", detail: `device list: ${(e as Error).message}` });
  }
  if (!verifyEd25519(fromBase64(wire.listSig), deviceListSigMessage(bytes), accountPub)) return untrusted(ctx, { kind: "keys", detail: "device list signature" });
  const fresh = deviceListFreshness(list, nowOf(ctx));
  if (fresh === "future") return untrusted(ctx, { kind: "keys", detail: "device list dated in the future" });
  if (trust) {
    if (list.listVersion < trust.listVersion || list.keyVersion < trust.keyVersion) return untrusted(ctx, { kind: "keys", detail: "an older device list (rollback)" });
    if (list.listVersion === trust.listVersion && wire.listBytes !== trust.listBytes && !opts.allowSame) {
      return untrusted(ctx, { kind: "keys", detail: "a different list at the same version" });
    }
  }
  if (fresh === "expired" && !opts.allowExpired) {
    setV2State(ctx.db, "keys_expired");
    throw new KeysExpired();
  }
  return list;
}

/** The trust state after accepting `list` (and maybe a new key version). */
export function withList(trust: Trust, wire: SignedListWire, list: DeviceList): Trust {
  const seen = { ...trust.seenDevices };
  for (const d of list.devices) seen[d.id] ??= toBase64(d.signPub);
  return { ...trust, listVersion: list.listVersion, listBytes: wire.listBytes, listSig: wire.listSig, seenDevices: seen };
}

/** Follows the server's key state from what this device trusts: verifies
 * the transitions, opens this device's envelope (data part only, so the
 * background task can do it), checks the bundle against the chain, and
 * adopts it. The seed part is stored as it came. Then checks the list and
 * head reports. `allowExpired`: see checkList. */
export async function adoptKeys(ctx: V2Context, device: DeviceKeys, keys: KeysResponse, opts: { allowExpired?: boolean } = {}): Promise<Bundle> {
  const trust = requireTrust(ctx);
  const old = await loadBundle(ctx, device);
  let bundle = old;
  let next = trust;
  if (keys.keyVersion < trust.keyVersion) return untrusted(ctx, { kind: "keys", detail: "an older key version (rollback)" });
  if (keys.keyVersion > trust.keyVersion) {
    const start = { keyVersion: trust.keyVersion, accountPub: fromBase64(trust.accountPub), chainHead: fromBase64(trust.chainHeads[trust.keyVersion]) };
    let steps;
    let state;
    try {
      ({ state, steps } = verifyTransitions(
        start,
        keys.transitions.map((t) => ({ transitionBytes: fromBase64(t.transitionBytes), sig: fromBase64(t.sig) })),
        verifyEd25519,
        nowOf(ctx),
      ));
    } catch (e) {
      return untrusted(ctx, { kind: "keys", detail: (e as Error).message });
    }
    if (state.keyVersion !== keys.keyVersion || !bytesEqual(state.accountPub, fromBase64(keys.accountPublicKey))) {
      return untrusted(ctx, { kind: "keys", detail: "the transitions don't reach the server's key" });
    }
    if (!keys.envelope) return untrusted(ctx, { kind: "keys", detail: "no envelope for this device" });
    const opened = checkEnvelopeData(await device.open(fromBase64(keys.envelope.data), envelopeDataAad(device.deviceId, keys.keyVersion)), keys.keyVersion, state.accountPub);
    if (!opened) return untrusted(ctx, { kind: "keys", detail: "this device's envelope doesn't check out" });
    try {
      checkAdoptedBundle(opened.bundle, old, steps);
    } catch (e) {
      return untrusted(ctx, { kind: "keys", detail: (e as Error).message });
    }
    bundle = opened.bundle;
    const mismatch = noteTransitions(ctx.db, steps.map((s) => s.transition), getCursor(ctx.db));
    if (mismatch) return untrusted(ctx, { kind: "record", detail: digestMismatchDetail(mismatch) });
    const heads = { ...trust.chainHeads };
    for (const s of steps) heads[s.transition.toVersion] = toBase64(s.chainHead);
    next = { ...trust, accountPub: keys.accountPublicKey, keyVersion: keys.keyVersion, chainHeads: heads };
    await storeBundle(ctx, device, opened.bundleBytes);
    setSealedSeed(ctx.db, { keyVersion: keys.keyVersion, sealed: keys.envelope.seed });
  } else if (keys.accountPublicKey !== trust.accountPub) {
    return untrusted(ctx, { kind: "keys", detail: "a different account key at the same version" });
  }
  const list = checkList(ctx, keys, fromBase64(next.accountPub), next, { allowSame: false, allowExpired: opts.allowExpired });
  if (list.keyVersion !== next.keyVersion) return untrusted(ctx, { kind: "keys", detail: "the list is at another key version" });
  if (!list.devices.some((d) => d.id === device.deviceId)) {
    setTrust(ctx.db, withList(next, keys, list));
    setV2State(ctx.db, "removed");
    throw new DeviceOut("removed");
  }
  next = withList(next, keys, list);
  setTrust(ctx.db, next);
  checkHeads(ctx, next, keys.heads);
  return bundle;
}

/** Fork detection (D9): every head report from a device this device has
 * ever seen must be signed by it and agree with this device's chain head
 * for that version. Returns the reports that checked out, whose state
 * digests the caller may compare (4.12). */
export function checkHeads(ctx: V2Context, trust: Trust, heads: HeadReportWire[]): HeadReportWire[] {
  const good: HeadReportWire[] = [];
  for (const h of heads) {
    const signPub = trust.seenDevices[h.deviceId];
    const mine = trust.chainHeads[h.keyVersion];
    if (!signPub || !mine) continue;
    let message: Uint8Array;
    try {
      message = headReportMessage({ deviceId: h.deviceId, keyVersion: h.keyVersion, chainHead: fromBase64(h.chainHead), appliedSeq: h.appliedSeq, stateDigest: fromBase64(h.stateDigest) });
    } catch {
      return untrusted(ctx, { kind: "fork", deviceId: h.deviceId });
    }
    const ok = verifyEd25519(fromBase64(h.sig), message, fromBase64(signPub));
    if (!ok || h.chainHead !== mine) untrusted(ctx, { kind: "fork", deviceId: h.deviceId });
    good.push(h);
  }
  return good;
}

/** keys_untrusted detail for a rotation whose oldStateDigest isn't this
 * device's state at its seq: a batch dropped, or one injected under the
 * old key (4.12). */
export const digestMismatchDetail = (m: { fromVersion: number; seq: number }) =>
  `the synced data at seq ${m.seq} doesn't match what the device that renewed key version ${m.fromVersion} saw (a change was dropped or added by the server)`;

/** The cutoffs of every older key version, from the bundle's keyring. */
export function cutoffsOf(bundle: Bundle): Map<number, string> {
  return new Map(bundle.keyring.filter((k) => k.cutoffHlc !== null).map((k) => [k.version, k.cutoffHlc!]));
}

/** bundleSig check for a bundle that came with a signature and the key
 * that should have made it. */
export const bundleSigned = (bundleBytes: Uint8Array, sig: Uint8Array, accountPub: Uint8Array) => verifyEd25519(sig, bundleSigMessage(bundleBytes), accountPub);
