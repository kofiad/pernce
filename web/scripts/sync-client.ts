// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A minimal sync v2 client for the server's checks and tests: device and
 * account keys from node:crypto (Ed25519), signed lists, transitions and
 * auth, over the app's HTTP interface. The server never opens envelopes or
 * recovery wraps, so those are random bytes here; everything it verifies
 * (signatures, list rules) is real.
 */
import { createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from "node:crypto";
import { authMessage, chainStart, deleteAccountMessage, deviceListSigMessage, encodeDeviceList, encodeTransition, headReportMessage, type DeviceEntry, type DeviceList, type DevicePlatform } from "@pernce/core/syncKeys";
import { toBase64, toBase64Url } from "@pernce/core/bytes";
import { type LinkRequestWire } from "@pernce/core/syncWire";

export const b64 = (n: number) => randomBytes(n).toString("base64");

export type Signer = { seed: Uint8Array; pub: Uint8Array };

export function newSigner(): Signer {
  const seed = new Uint8Array(randomBytes(32));
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed)]), format: "der", type: "pkcs8" });
  return { seed, pub: new Uint8Array(createPublicKey(key).export({ format: "der", type: "spki" }).subarray(12)) };
}

export function signWith(s: Signer, message: Uint8Array): Uint8Array {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(s.seed)]), format: "der", type: "pkcs8" });
  return new Uint8Array(sign(null, message, key));
}

export type TestDevice = { id: string; signer: Signer; entry: DeviceEntry; lastTs: number };

export function newDevice(name: string, platform: DevicePlatform = "ios", addedAt = Date.now()): TestDevice {
  const signer = newSigner();
  const id = randomUUID();
  const box = new Uint8Array(randomBytes(32));
  return {
    id,
    signer,
    lastTs: 0,
    entry: { id, name, platform, signPub: signer.pub, boxPub: box, adminPub: platform === "web" ? box : new Uint8Array(randomBytes(32)), addedAt },
  };
}

export function linkRequestOf(d: TestDevice, replaces: string | null = null): LinkRequestWire {
  return {
    deviceId: d.id,
    name: d.entry.name,
    platform: d.entry.platform,
    signPub: toBase64(d.entry.signPub),
    boxPub: toBase64(d.entry.boxPub),
    adminPub: toBase64(d.entry.adminPub),
    replaces,
  };
}

export function signedList(account: Signer, list: DeviceList) {
  const bytes = encodeDeviceList(list);
  return { listBytes: toBase64(bytes), listSig: toBase64(signWith(account, deviceListSigMessage(bytes))) };
}

export const envelope = () => ({ data: b64(400), seed: b64(104) });

export function authBody(d: TestDevice, audience: string, nowMs: number) {
  const ts = Math.max(nowMs, d.lastTs + 1);
  d.lastTs = ts;
  return { deviceId: d.id, ts, sig: toBase64(signWith(d.signer, authMessage(audience, d.id, ts))) };
}

export function deleteBody(d: TestDevice, audience: string, nowMs: number) {
  const ts = Math.max(nowMs, d.lastTs + 1);
  d.lastTs = ts;
  return { ts, sig: toBase64(signWith(d.signer, deleteAccountMessage(audience, d.id, ts))) };
}

export function headBody(d: TestDevice, keyVersion: number, chainHead: Uint8Array, appliedSeq = 0, stateDigest = new Uint8Array(128)) {
  const message = headReportMessage({ deviceId: d.id, keyVersion, chainHead, appliedSeq, stateDigest });
  return { keyVersion, chainHead: toBase64(chainHead), appliedSeq, stateDigest: toBase64(stateDigest), sig: toBase64(signWith(d.signer, message)) };
}

export function transition(oldAccount: Signer, t: { fromVersion: number; newPub: Uint8Array; listVersion: number; cutoffHlc: string; seq: number; oldStateDigest?: Uint8Array }) {
  const bytes = encodeTransition({ ...t, oldStateDigest: t.oldStateDigest ?? new Uint8Array(128), toVersion: t.fromVersion + 1 });
  return { transitionBytes: toBase64(bytes), transition: toBase64(signWith(oldAccount, bytes)) };
}

export const newLinkId = () => toBase64Url(new Uint8Array(randomBytes(16)));
export const firstChainHead = (account: Signer) => chainStart(1, account.pub);
