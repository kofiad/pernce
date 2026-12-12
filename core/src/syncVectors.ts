// SPDX-License-Identifier: AGPL-3.0-only
import { utf8Encode } from "./bytes";
import {
  authMessage,
  bundleSigMessage,
  chainNext,
  chainStart,
  deleteAccountMessage,
  deviceListSigMessage,
  encodeBundle,
  encodeDeviceList,
  encodeTransition,
  envelopeDataAad,
  envelopeDataPlaintext,
  envelopeSeedAad,
  headReportMessage,
  linkApprovalTag,
  linkMatchingCode,
  linkRequestMac,
  recoveryAad,
  recoveryDerivations,
  recoveryPlaintext,
  sealToKey,
  type LinkRequest,
} from "./syncKeys";
import { batchAad, batchHash, encodeBatch, encodeHandoffDescriptor, encodeRecord, encodeSnapshot, handoffAad, snapshotAad, ZERO_HASH } from "./syncBatch";

/** Fixed test vectors for every sync v2 message that is signed, MACed,
 * sealed or hashed (docs/sync-v2-plan.md 6). Core's tests pin the SHA-256
 * of each message; mobile's tests (@noble) and the server's (WebCrypto)
 * check the same messages and signatures, so no side can drift.
 *
 * The keys are fixed byte patterns, not real secrets. */

const fill = (byte: number, n = 32) => new Uint8Array(n).fill(byte);

/** Ed25519 seeds; their public keys come from each platform's library. */
export const VECTOR_SEEDS = {
  account: fill(0x11),
  account2: fill(0x12),
  deviceA: fill(0x21),
  deviceB: fill(0x22),
} as const;

/** The public keys of VECTOR_SEEDS (RFC 8032), as every library must
 * derive them. */
export const VECTOR_PUBLIC_KEYS = {
  account: "d04ab232742bb4ab3a1368bd4615e4e6d0224ab71a016baf8520a332c9778737",
  account2: "204040e364c10f2bec9c1fe500a1cd4c247c89d650a01ed7e82caba867877c21",
  deviceA: "884b8857f4eaa1613c61504db34d4beaf346517a0e31de3cddd4d9b4201d9d0b",
  deviceB: "a09aa5f47a6759802ff955f8dc2d2a14a5c99d23be97f864127ff9383455a4f0",
} as const;

export const VECTOR_IDS = {
  deviceA: "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a",
  deviceB: "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b",
  handoff: "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c",
} as const;

export const VECTOR_AUDIENCE = "https://pernce.vercel.app";
export const VECTOR_TS = 1_790_000_000_000;
export const VECTOR_HLC = "1790000000000-0000-3f2a9c1e";
export const VECTOR_HLC_LATER = "1790000005000-0001-3f2a9c1e";

/** Builds every vector message from the public keys a platform derived
 * from VECTOR_SEEDS (so the vectors also check key derivation). */
export function vectorMessages(pub: Record<keyof typeof VECTOR_SEEDS, Uint8Array>): Record<string, Uint8Array> {
  const deviceA = {
    id: VECTOR_IDS.deviceA,
    name: "iPhone",
    platform: "ios" as const,
    signPub: pub.deviceA,
    boxPub: fill(0x31),
    adminPub: fill(0x32),
    addedAt: VECTOR_TS,
  };
  const deviceB = {
    id: VECTOR_IDS.deviceB,
    name: "Chrome on Mac",
    platform: "web" as const,
    signPub: pub.deviceB,
    boxPub: fill(0x41),
    adminPub: fill(0x41),
    addedAt: VECTOR_TS + 1,
  };
  const listBytes = encodeDeviceList({ listVersion: 2, keyVersion: 1, issuedAt: VECTOR_TS, devices: [deviceB, deviceA] });
  const transitionBytes = encodeTransition({ fromVersion: 1, toVersion: 2, newPub: pub.account2, listVersion: 3, cutoffHlc: VECTOR_HLC });
  const head1 = chainStart(1, pub.account);
  const head2 = chainNext(head1, transitionBytes);
  const recovery = recoveryDerivations(fill(0x51));
  const bundleBytes = encodeBundle({
    keyVersion: 2,
    chainHead: head2,
    recoveryPub: fill(0x52),
    recoveryAuth: recovery.auth,
    keyring: [
      { version: 1, cutoffHlc: VECTOR_HLC, dataKey: fill(0x61) },
      { version: 2, cutoffHlc: null, dataKey: fill(0x62) },
    ],
  });
  const req: LinkRequest = { deviceId: deviceB.id, name: deviceB.name, platform: deviceB.platform, signPub: deviceB.signPub, boxPub: deviceB.boxPub, adminPub: deviceB.adminPub, replaces: null };
  const linkId = fill(0x71, 16);
  const k = fill(0x72);
  const record = encodeRecord({ collection: "transaction", id: "tx-1", hlc: VECTOR_HLC, deleted: false, payload: utf8Encode('{"amount":1250}') });
  const tombstone = encodeRecord({ collection: "account", id: "acc-1", hlc: VECTOR_HLC_LATER, deleted: true, payload: new Uint8Array(0) });
  const batch = encodeBatch({
    deviceId: deviceA.id,
    deviceSeq: 1,
    prevHash: ZERO_HASH,
    records: [
      { collection: "transaction", id: "tx-1", hlc: VECTOR_HLC, deleted: false, payload: utf8Encode('{"amount":1250}') },
      { collection: "account", id: "acc-1", hlc: VECTOR_HLC_LATER, deleted: true, payload: new Uint8Array(0) },
    ],
  });
  return {
    listBytes,
    listSig: deviceListSigMessage(listBytes),
    transitionBytes,
    chainStart: head1,
    chainNext: head2,
    bundleBytes,
    bundleSig: bundleSigMessage(bundleBytes),
    envelopeData: envelopeDataPlaintext(bundleBytes, fill(0x81, 64)),
    envelopeDataAad: envelopeDataAad(deviceB.id, 2),
    envelopeSeedAad: envelopeSeedAad(deviceB.id, 2),
    sealToKey: sealToKey(fill(0x91), fill(0x92), fill(0x93)),
    recoveryBoxSecret: recovery.boxSecret,
    recoveryAuth: recovery.auth,
    recoveryPlaintext: recoveryPlaintext(bundleBytes, VECTOR_SEEDS.account2),
    recoveryAad: recoveryAad(2),
    linkMac: linkRequestMac(k, linkId, req),
    linkTag: linkApprovalTag(k, linkId, req, { accountPub: pub.account, listBytes, envelopeData: fill(0xa1, 80), envelopeSeed: fill(0xa2, 80) }),
    linkSas: utf8Encode(linkMatchingCode(k, linkId, req)),
    auth: authMessage(VECTOR_AUDIENCE, deviceA.id, VECTOR_TS),
    deleteAccount: deleteAccountMessage(VECTOR_AUDIENCE, deviceA.id, VECTOR_TS),
    headReport: headReportMessage(deviceA.id, 2, head2),
    record,
    tombstone,
    batch,
    batchHash: batchHash(batch),
    batchAad: batchAad(2, deviceA.id),
    snapshot: encodeSnapshot({ seq: 42, chains: [{ deviceId: deviceA.id, deviceSeq: 1, hash: batchHash(batch) }], records: [] }),
    snapshotAad: snapshotAad(VECTOR_IDS.handoff),
    handoffDescriptor: encodeHandoffDescriptor({ handoffId: VECTOR_IDS.handoff, targetDeviceId: deviceB.id, sourceDeviceId: deviceA.id, seq: 42, blobHash: fill(0xb1), size: 1234, blobKey: fill(0xb2) }),
    handoffAad: handoffAad(2, VECTOR_IDS.handoff, deviceB.id),
  };
}

/** SHA-256 (hex) of each vector message. */
export const VECTOR_HASHES: Record<string, string> = {
  listBytes: "bf0cb11e9098e48dd1b8aee42be7958faf74985cd4fec723d0b63d176ba1603e",
  listSig: "e63fd44047f657a9a5ff96b1c106312ffe31a0ca32c1b884d143677e4793bc18",
  transitionBytes: "38518b04ded5b8699d6378124e37f97efb26fc388e21126ced694f4d23d66dc9",
  chainStart: "4250c702db3d10d5bc6173063094eb20ba258a06f802b6a6ee0f2ddab4f93771",
  chainNext: "cbdf39f8cd4b076a41a909d80d9f98076fe04cf2d13d659bc8f71e5914f63b16",
  bundleBytes: "3753737701712fddbdead509d25a10f4df7b13c84847a299ec7f71acf9ac7559",
  bundleSig: "d2174efb0bb4202cc3b7e961344b89cb41c01a7d0ed73c219017fc6140dea108",
  envelopeData: "a4d4bc10a71e8e32d7f08a7ac1a41fc5685d661fcc19ad140b613950dd560e58",
  envelopeDataAad: "c691a67d64b4087cdb96c2df5dc45a8fd9d3b99f8ddb4bfd1e0ca060697a507c",
  envelopeSeedAad: "7f3ea1ca82b094d42e0859a604494d53443fc6201d059660cc2f4f3a5bf98e6b",
  sealToKey: "f8a46b85e97b00a3528b1404a703bf4ab12ca34741f64d9fdafa9fd746efddf9",
  recoveryBoxSecret: "187a68ef728b2bd6c57b9903bc56e4a316ff9e3ef50c23651355faf01ff08399",
  recoveryAuth: "6557d485aca92121a62eb60eaf45da6e3606c183bcaf3c70a2788ff172dbc5f5",
  recoveryPlaintext: "d2ce771382988a14fe466a4b8fdd976f88967b50d1affc6885c502b2374c1e9c",
  recoveryAad: "14771a4fb8e47ca79eac5f1e66cc2f0628e1082772b75fb51a3bbd4fe46b6ecd",
  linkMac: "93e433e287db975074e184735fd7023cbe8538c39a875278820d1965ff4a73af",
  linkTag: "2bd2c4e1be8af5fd78eefbae81b78fffb30146ebe19a1f954b6bffa13c6afdd6",
  linkSas: "3028109ab7ce1f7b3ad1261d40f3085be1d5bc08e0bd13a5939677e2a7a55fe9",
  auth: "08ca945ae43ecd5c1ccb1fb36db3077798b079e3f50b44ebd5b817c503d54c1a",
  deleteAccount: "682234c085c35527bf0dd09a5b5fcecf950a3af3343ce20e1e8cc96d442d1a38",
  headReport: "df17a9a2e2dd7dafe3b172a06b0bf26224e0cd70fa815652814828e093b44ab7",
  record: "4ff77e8dde6ef2bde37788231ec7a23b78e1b5fd168b8e176afc4bafa430afb5",
  tombstone: "f71aeabb6d3a6bf40f87526004a16b02026ab56be79bde12a6e07a109d20cbfc",
  batch: "88c280af7ab03c890659ad2b2231420fd3f55937b04af2d53d5f378058192d02",
  batchHash: "45b6d162992bee9a01e577a10fd9547288f7987a6dd4ef6e4c3b47e77b3a845d",
  batchAad: "10ae66dd308cd7ab1a5af124e736b619993fc3c670feab0540bb9785fc04afce",
  snapshot: "4b41dca25a5a4674d4f8895db44ee2e58c18fd60b2e15c647a92f8820a840071",
  snapshotAad: "a0180c73f97da408c98c592089cd25852f046e700de0aec63d565613a7fa08b5",
  handoffDescriptor: "cbc47277bc08a91b979b2bf35a62fbcb74138e92957919af3e07ffcb566de6a2",
  handoffAad: "83929686097a14a5e42f5e4b035af7ced0f14e80a8adeb9ba9c4fb23720ad6aa",
};

/** Ed25519 signatures (hex) with the seeds above: who signs which message. */
export const VECTOR_SIGNERS = {
  listSig: "account",
  transitionBytes: "account",
  bundleSig: "account2",
  auth: "deviceA",
  deleteAccount: "deviceA",
  headReport: "deviceA",
} as const satisfies Record<string, keyof typeof VECTOR_SEEDS>;

export const VECTOR_SIGNATURES: Record<keyof typeof VECTOR_SIGNERS, string> = {
  listSig: "0c20059226cdc7f10c9dbfae6ae08ec699672309d974a8e53e7757184a6ac091bcb1fd98529771f761cbfee9a37eef0b969ff035002b7ebfd9d16496bf87a405",
  transitionBytes: "c92c3db801add7373a315016526b1c90c86f6982152c62611a9693854e9d2e6dead312e639fe8eba067f944e0c6f1b2ce6a514589eb4e78613aca2665575350e",
  bundleSig: "611a5deaab36756f9ca7eb64168c401423ed995794cd27d0991543608a9389c0c6a6dd0afdbf6f479767f2bf42719c9ddcc644df39a4652c2d4b81abfbec3c01",
  auth: "eb80ec9e1c1833a4aaa6c5ba57d26e83936d446dda4198f4c69e59aacef3eb23c3abde689e86653aaf9d9f0c82ffc9d2c598f91c877fe1d7fc54efd77e7f6403",
  deleteAccount: "a934aa0bcdd1f0587304cdfb0900a50586e40c88b3d1540bc606d51a592b93025c03b86ec799742928aa26dd9b736570610b48486de17d2207b7bc42c645f608",
  headReport: "93d399620bfbeeed5b6084ff95e8a44e273fb0d680ac4ca866a736f068531a9bc05003af4d7ed01aa2505b13f897f61be20ac8186d8cdedcd8d2cc2dac3ad808",
};
