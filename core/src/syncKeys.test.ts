// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { test } from "node:test";
import { fromHex, toHex, utf8Encode } from "./bytes";
import { enc, uuid } from "./enc";
import {
  checkAdoptedBundle,
  checkLinkRequest,
  chainNext,
  chainStart,
  deviceListFreshness,
  diffDeviceLists,
  encodeBundle,
  encodeDeviceList,
  encodeTransition,
  formatLinkQr,
  linkMatchingCode,
  normalizeDeviceName,
  parseBundle,
  parseDeviceList,
  parseLinkQr,
  parseTransition,
  recoveryDerivations,
  rotateBundle,
  SYNC_V2_LIMITS,
  unwrapRecovery,
  verifyTransitions,
  wrapRecovery,
  type Bundle,
  type DeviceEntry,
  type Ed25519Verify,
  type LinkRequest,
} from "./syncKeys";
import { VECTOR_HASHES, VECTOR_PUBLIC_KEYS, VECTOR_SEEDS, VECTOR_SIGNATURES, VECTOR_SIGNERS, vectorMessages } from "./syncVectors";

// ---- Ed25519 through node:crypto (OpenSSL), as the server's WebCrypto ----

const privateKey = (seed: Uint8Array) =>
  createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed)]), format: "der", type: "pkcs8" });
const publicKeyOf = (seed: Uint8Array) => new Uint8Array(createPublicKey(privateKey(seed)).export({ format: "der", type: "spki" }).subarray(12));
const signWith = (seed: Uint8Array, msg: Uint8Array) => new Uint8Array(sign(null, msg, privateKey(seed)));
const nodeVerify: Ed25519Verify = (sig, msg, pub) =>
  verify(null, msg, createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(pub).toString("base64url") }, format: "jwk" }), sig);

const seed = () => new Uint8Array(randomBytes(32));
const NOW = 1_790_000_000_000;
const hlc = (ms: number) => `${ms}-0000-node`;
/** a state digest to commit to (its value doesn't matter here) */
const D = new Uint8Array(128).fill(0x5a);

function device(n: number, extra: Partial<DeviceEntry> = {}): DeviceEntry {
  return {
    id: `0000000${n}-0000-4000-8000-00000000000${n}`,
    name: `Device ${n}`,
    platform: "ios",
    signPub: publicKeyOf(Uint8Array.from({ length: 32 }, () => n)),
    boxPub: new Uint8Array(32).fill(n),
    adminPub: new Uint8Array(32).fill(n + 100),
    addedAt: NOW,
    ...extra,
  };
}

test("vectors: every message hashes to its pinned value, and OpenSSL makes the pinned signatures", () => {
  const pub = Object.fromEntries(Object.entries(VECTOR_SEEDS).map(([k, s]) => [k, publicKeyOf(s)])) as Record<keyof typeof VECTOR_SEEDS, Uint8Array>;
  for (const [k, v] of Object.entries(VECTOR_PUBLIC_KEYS)) assert.equal(toHex(pub[k as keyof typeof pub]), v, k);
  const m = vectorMessages(pub);
  assert.deepEqual(Object.keys(m).sort(), Object.keys(VECTOR_HASHES).sort());
  for (const [name, bytes] of Object.entries(m)) assert.equal(createHash("sha256").update(bytes).digest("hex"), VECTOR_HASHES[name], name);
  for (const [name, who] of Object.entries(VECTOR_SIGNERS)) {
    const sig = signWith(VECTOR_SEEDS[who], m[name]);
    assert.equal(toHex(sig), VECTOR_SIGNATURES[name as keyof typeof VECTOR_SIGNATURES], name);
    assert.ok(nodeVerify(sig, m[name], pub[who]));
  }
});

test("device list: canonical, sorted, capped at 8, strict to parse", () => {
  const list = { listVersion: 3, keyVersion: 2, issuedAt: NOW, devices: [device(2), device(1)] };
  const bytes = encodeDeviceList(list);
  const parsed = parseDeviceList(bytes);
  assert.deepEqual(parsed.devices.map((d) => d.id), [device(1).id, device(2).id]);
  assert.deepEqual(encodeDeviceList(parsed), bytes);

  assert.throws(() => encodeDeviceList({ ...list, devices: Array.from({ length: 9 }, (_, i) => device(i + 1)) }));
  assert.throws(() => encodeDeviceList({ ...list, devices: [device(1), device(1)] }));
  assert.throws(() => encodeDeviceList({ ...list, devices: [device(1, { name: " padded " })] }));
  assert.throws(() => encodeDeviceList({ ...list, devices: [device(1, { platform: "windows" as never })] }));
  assert.throws(() => encodeDeviceList({ ...list, devices: [device(1, { signPub: fromHex("0100000000000000000000000000000000000000000000000000000000000000") })] }));
  assert.throws(() => encodeDeviceList({ ...list, devices: [device(1, { id: "abcdef01-0000-4000-8000-000000000001".toUpperCase() })] }));

  // Out of order: the same entries, encoded unsorted by hand.
  const [d1, d2] = parsed.devices;
  const fields = (d: DeviceEntry) => [uuid(d.id), d.name, d.platform, d.signPub, d.boxPub, d.adminPub, d.addedAt];
  assert.throws(() => parseDeviceList(enc("pernce-devices-v1", 3, 2, NOW, 2, ...fields(d2), ...fields(d1))), /canonical/);
  assert.throws(() => parseDeviceList(bytes.subarray(0, bytes.length - 1)));
});

test("device list: names are trimmed, NFC and cut to 64 bytes at a character boundary", () => {
  assert.equal(normalizeDeviceName("  Café "), "Café");
  const long = normalizeDeviceName("日".repeat(30)); // 3 bytes each
  assert.equal(long, "日".repeat(21));
  assert.ok(utf8Encode(long).length <= SYNC_V2_LIMITS.deviceNameBytes);
});

test("device list: expiry after 35 days, and none from the future", () => {
  const list = { listVersion: 1, keyVersion: 1, issuedAt: NOW, devices: [device(1)] };
  assert.equal(deviceListFreshness(list, NOW), "ok");
  assert.equal(deviceListFreshness(list, NOW + SYNC_V2_LIMITS.listMaxAgeMs), "ok");
  assert.equal(deviceListFreshness(list, NOW + SYNC_V2_LIMITS.listMaxAgeMs + 1), "expired");
  assert.equal(deviceListFreshness(list, NOW - SYNC_V2_LIMITS.authSkewMs - 1), "future");
});

test("device list: the diff names added, removed and changed entries", () => {
  const a = { listVersion: 1, keyVersion: 1, issuedAt: NOW, devices: [device(1), device(2)] };
  const b = { listVersion: 2, keyVersion: 1, issuedAt: NOW, devices: [device(2, { name: "Renamed" }), device(3)] };
  const d = diffDeviceLists(a, b);
  assert.deepEqual(d.added.map((x) => x.id), [device(3).id]);
  assert.deepEqual(d.removed.map((x) => x.id), [device(1).id]);
  assert.deepEqual(d.changed, [device(2).id]);
});

test("transitions: a chain verifies from the trusted key, and every break is caught", () => {
  const s1 = seed();
  const s2 = seed();
  const s3 = seed();
  const start = { keyVersion: 1, accountPub: publicKeyOf(s1), chainHead: chainStart(1, publicKeyOf(s1)) };
  const t12 = encodeTransition({ fromVersion: 1, toVersion: 2, newPub: publicKeyOf(s2), listVersion: 4, cutoffHlc: hlc(NOW - 1000), seq: 10, oldStateDigest: D });
  const t23 = encodeTransition({ fromVersion: 2, toVersion: 3, newPub: publicKeyOf(s3), listVersion: 6, cutoffHlc: hlc(NOW), seq: 20, oldStateDigest: D });
  const chain = [
    { transitionBytes: t12, sig: signWith(s1, t12) },
    { transitionBytes: t23, sig: signWith(s2, t23) },
  ];
  const { state, steps } = verifyTransitions(start, chain, nodeVerify, NOW);
  assert.equal(state.keyVersion, 3);
  assert.deepEqual(state.accountPub, publicKeyOf(s3));
  assert.deepEqual(state.chainHead, chainNext(chainNext(start.chainHead, t12), t23));
  assert.equal(steps[1].transition.cutoffHlc, hlc(NOW));
  assert.deepEqual(parseTransition(t12).newPub, publicKeyOf(s2));
  assert.equal(parseTransition(t12).seq, 10);
  assert.deepEqual(parseTransition(t12).oldStateDigest, D);
  assert.throws(() => encodeTransition({ ...parseTransition(t12), oldStateDigest: new Uint8Array(32) }), /digest/);
  // A device without the whole stream commits to no digest (an empty field).
  const noClaim = encodeTransition({ ...parseTransition(t12), oldStateDigest: null });
  assert.equal(parseTransition(noClaim).oldStateDigest, null);

  // Signed by the wrong key (a removed device's old key signing the second step).
  assert.throws(() => verifyTransitions(start, [chain[0], { transitionBytes: t23, sig: signWith(s1, t23) }], nodeVerify, NOW), /isn't signed/);
  // Skips a version.
  assert.throws(() => verifyTransitions(start, [chain[1]], nodeVerify, NOW), /expected 1/);
  // A cutoff in the future.
  const future = encodeTransition({ fromVersion: 1, toVersion: 2, newPub: publicKeyOf(s2), listVersion: 4, cutoffHlc: hlc(NOW + SYNC_V2_LIMITS.cutoffAheadMs + 1), seq: 10, oldStateDigest: D });
  assert.throws(() => verifyTransitions(start, [{ transitionBytes: future, sig: signWith(s1, future) }], nodeVerify, NOW), /future/);
  // Bad fields can't even be encoded.
  assert.throws(() => encodeTransition({ fromVersion: 1, toVersion: 3, newPub: publicKeyOf(s2), listVersion: 4, cutoffHlc: hlc(NOW), seq: 20, oldStateDigest: D }));
});

function bundleV1(): Bundle {
  return {
    keyVersion: 1,
    chainHead: new Uint8Array(32).fill(7),
    recoveryPub: new Uint8Array(32).fill(8),
    recoveryAuth: new Uint8Array(32).fill(9),
    keyring: [{ version: 1, cutoffHlc: null, dataKey: new Uint8Array(32).fill(1) }],
  };
}

test("bundle: round-trips, rotates, and its keyring rules hold", () => {
  const b1 = bundleV1();
  assert.deepEqual(parseBundle(encodeBundle(b1)), b1);
  const b2 = rotateBundle(b1, { dataKey: new Uint8Array(32).fill(2), cutoffHlc: hlc(NOW), chainHead: new Uint8Array(32).fill(3) });
  assert.equal(b2.keyVersion, 2);
  assert.deepEqual(b2.keyring.map((k) => [k.version, k.cutoffHlc]), [[1, hlc(NOW)], [2, null]]);
  assert.deepEqual(parseBundle(encodeBundle(b2)), b2);

  assert.throws(() => encodeBundle({ ...b2, keyring: [b2.keyring[1], b2.keyring[0]] }));
  assert.throws(() => encodeBundle({ ...b2, keyring: [{ ...b2.keyring[0], cutoffHlc: null }, b2.keyring[1]] }));
  assert.throws(() => encodeBundle({ ...b2, keyVersion: 3 }));
});

test("bundle: adopting checks the chain head, the old keys and the cutoffs", () => {
  const old = bundleV1();
  const s2 = seed();
  const t = encodeTransition({ fromVersion: 1, toVersion: 2, newPub: publicKeyOf(s2), listVersion: 2, cutoffHlc: hlc(NOW), seq: 20, oldStateDigest: D });
  const head = chainNext(old.chainHead, t);
  const steps = [{ transition: parseTransition(t), chainHead: head }];
  const good = rotateBundle(old, { dataKey: new Uint8Array(32).fill(2), cutoffHlc: hlc(NOW), chainHead: head });
  checkAdoptedBundle(good, old, steps);
  assert.throws(() => checkAdoptedBundle({ ...good, chainHead: new Uint8Array(32) }, old, steps), /chain head/);
  assert.throws(() => checkAdoptedBundle({ ...good, keyring: [{ ...good.keyring[0], dataKey: new Uint8Array(32).fill(5) }, good.keyring[1]] }, old, steps), /changes key version 1/);
  assert.throws(() => checkAdoptedBundle({ ...good, keyring: [{ ...good.keyring[0], cutoffHlc: hlc(NOW + 1) }, good.keyring[1]] }, old, steps), /cutoff/);
});

test("recovery: derivations are fixed, and the MAC catches a forged wrap", () => {
  const key = new Uint8Array(32).fill(0x51);
  const d = recoveryDerivations(key);
  assert.notDeepEqual(d.boxSecret, d.auth);
  const sealed = new Uint8Array(randomBytes(100));
  const wrapped = wrapRecovery(d.auth, sealed);
  assert.deepEqual(unwrapRecovery(d.auth, wrapped), sealed);
  const forged = Uint8Array.from(wrapped);
  forged[3] ^= 1;
  assert.equal(unwrapRecovery(d.auth, forged), null);
  assert.equal(unwrapRecovery(recoveryDerivations(new Uint8Array(32)).auth, wrapped), null);
});

test("link: QR codes round-trip, foreign or malformed ones are refused, codes are 6 digits", () => {
  const qr = { origin: "https://pernce.vercel.app", linkId: new Uint8Array(randomBytes(16)), k: new Uint8Array(randomBytes(32)) };
  const text = formatLinkQr(qr);
  assert.deepEqual(parseLinkQr(text), qr);
  assert.equal(parseLinkQr(text.replace("v=1", "v=2")), null);
  assert.equal(parseLinkQr("https://example.com"), null);
  assert.equal(parseLinkQr(formatLinkQr({ ...qr, origin: "javascript:alert(1)" })), null);
  assert.equal(parseLinkQr(formatLinkQr({ ...qr, origin: "https://a.example/path" })), null);

  const req: LinkRequest = { deviceId: device(1).id, name: "Pixel", platform: "android", signPub: device(1).signPub, boxPub: device(1).boxPub, adminPub: device(1).adminPub, replaces: null };
  checkLinkRequest(req);
  checkLinkRequest({ ...req, replaces: device(2).id });
  assert.throws(() => checkLinkRequest({ ...req, replaces: req.deviceId }));
  assert.throws(() => checkLinkRequest({ ...req, name: "" }));
  const code = linkMatchingCode(qr.k, qr.linkId, req);
  assert.match(code, /^\d{6}$/);
  assert.notEqual(linkMatchingCode(qr.k, qr.linkId, { ...req, name: "Other" }), code);
});
