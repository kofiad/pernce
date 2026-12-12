// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import { BACKUP_CHUNK_BYTES, enc, encodeBackupContent, parseBackupContent, splitBackupFile, toHex, utf8Decode, utf8Encode } from "@pernce/core";
import { deflateSync, inflateSync } from "fflate";
import { setRandomSource } from "../sync/keys";
import { formatRecoveryKey } from "../sync/recoveryKey";
import { createAccount, listAccounts } from "./accounts";
import { exportBackup } from "./backup";
import { listCategories } from "./categories";
import {
  backupPasskeyOf,
  encryptBackupContent,
  makeEncryptedBackup,
  openEncryptedBackup,
  passkeyValuesOf,
  recoveryValuesOf,
  restoreEncryptedBackup,
} from "./encryptedBackup";
import { setupProfile } from "./profile";
import { createTestDb } from "./test-utils";
import { createTransaction, listTransactions } from "./transactions";

setRandomSource((n) => webcrypto.getRandomValues(new Uint8Array(n)));

const keyBytes = () => webcrypto.getRandomValues(new Uint8Array(32));

test("an encrypted backup restores into a fresh device with the recovery key", async () => {
  const a = await createTestDb();
  setupProfile(a, { name: "Ama", baseCurrency: "GHS" });
  const acc = createAccount(a, { name: "Wave", type: "mobile_money", currency: "XOF", color: "primary", openingBalance: 5000_00 });
  const salary = listCategories(a).find((x) => x.kind === "income")!.id;
  createTransaction(a, { type: "income", accountId: acc, amount: 1250_00, note: "Salary", occurredAt: "2026-10-01", categoryId: salary });
  const key = keyBytes();
  const file = makeEncryptedBackup(a, recoveryValuesOf(key), { syncMeta: '{"cursor":42}' });
  assert.ok(!new TextDecoder("latin1").decode(file).includes("Salary"), "nothing readable in the file");

  // Restore is reached from Your data, after setup: the device has a
  // profile of its own, which the backup's replaces.
  const b = await createTestDb();
  setupProfile(b, { name: "New phone", baseCurrency: "USD" });
  const report = restoreEncryptedBackup(b, file, formatRecoveryKey(key));
  assert.equal(report.syncMeta, '{"cursor":42}');
  assert.deepEqual(listAccounts(b).map((x) => x.name), ["Wave"]);
  assert.equal(listTransactions(b)[0].note, "Salary");
  // Every row the backup holds comes back identical, and so does the
  // profile. Restore adds and updates, never deletes, so the new device's
  // own setup rows stay alongside; categories are matched onto its own by
  // name and kind, so they and the rows pointing at them are compared by
  // name. Not compared: createdAt/updatedAt, which the import stamps afresh.
  type Row = Record<string, unknown> & { id: string };
  const data = (db: typeof a) => {
    const x = exportBackup(db);
    const catName = new Map(x.categories.map((c) => [c.id, `${c.kind}:${c.name}`]));
    const clean = (rows: object[], byName = false) =>
      (rows as Row[]).map(({ createdAt: _c, updatedAt: _u, ...r }) => {
        const out: Row = { ...r, id: r.id };
        if (byName) delete (out as Partial<Row>).id;
        if (typeof r.categoryId === "string") out.categoryId = catName.get(r.categoryId);
        return out;
      });
    return {
      profile: x.profile,
      accounts: clean(x.accounts),
      categories: clean(x.categories, true),
      transactions: clean(x.transactions),
      budgets: clean(x.budgets),
      rateOverrides: x.rateOverrides,
    };
  };
  const before = data(a);
  const after = data(b);
  assert.deepEqual(after.profile, before.profile);
  assert.deepEqual(after.rateOverrides, before.rateOverrides);
  for (const c of before.categories) assert.ok(after.categories.some((r) => JSON.stringify(r) === JSON.stringify(c)), `category ${String(c.name)}`);
  for (const table of ["accounts", "transactions", "budgets"] as const) {
    const restored = new Map(after[table].map((r) => [r.id, r]));
    for (const row of before[table]) assert.deepEqual(restored.get(row.id), row, `${table} ${row.id}`);
  }
});

test("the wrong key, a damaged or cut file, swapped chunks and other files are all refused", async () => {
  const key = keyBytes();
  const values = recoveryValuesOf(key);
  // Three chunks of content (built directly so the size is controlled).
  const content = encodeBackupContent({ compression: "none", json: utf8Encode("x".repeat(BACKUP_CHUNK_BYTES * 2 + 100)), syncMeta: null, recovery: null });
  const file = encryptBackupContent(content, values, Date.now());
  assert.equal(splitBackupFile(file).chunks.length, 3);
  assert.equal(openEncryptedBackup(file, formatRecoveryKey(key)).json.length, BACKUP_CHUNK_BYTES * 2 + 100);

  assert.throws(() => openEncryptedBackup(file, formatRecoveryKey(keyBytes())), /doesn’t open|doesn't open/);
  assert.throws(() => openEncryptedBackup(file, "not a key"), /recovery key/);
  assert.throws(() => openEncryptedBackup(file.subarray(0, file.length - 10), formatRecoveryKey(key)), /cut short/);
  assert.throws(() => openEncryptedBackup(new Uint8Array([...file, 1]), formatRecoveryKey(key)), /extra bytes/);
  assert.throws(() => openEncryptedBackup(new TextEncoder().encode('{"format":"pernce-mobile-backup"}'), formatRecoveryKey(key)), /isn't an encrypted Pernce backup/);

  const { chunks } = splitBackupFile(file);
  const start = file.length - chunks[1].length - chunks[2].length;
  const swapped = Uint8Array.from(file);
  // Chunks 0 and 1 have the same size: swap them.
  const c0 = file.subarray(start - chunks[0].length, start);
  const c1 = file.subarray(start, start + chunks[1].length);
  swapped.set(c1, start - chunks[0].length);
  swapped.set(c0, start);
  assert.throws(() => openEncryptedBackup(swapped, formatRecoveryKey(key)), /damaged/);

  // A changed header (here the creation time) breaks every chunk's binding.
  const tampered = Uint8Array.from(file);
  const createdAtOffset = 12 + 4 + "pernce-backup-v1".length + 4 + 8 + 4 + 16 + 4 + 7;
  tampered[createdAtOffset] ^= 1;
  assert.throws(() => openEncryptedBackup(tampered, formatRecoveryKey(key)), /damaged/);

  // One flipped bit anywhere in a chunk's ciphertext or tag: first, middle
  // and last chunk.
  for (const offset of [start - chunks[0].length, start + 1000, file.length - 1]) {
    const flipped = Uint8Array.from(file);
    flipped[offset] ^= 0x01;
    assert.throws(() => openEncryptedBackup(flipped, formatRecoveryKey(key)), /damaged/);
  }

  // The last chunk dropped, with the header left as is: cut short.
  const lastDropped = file.subarray(0, file.length - chunks[2].length);
  assert.throws(() => openEncryptedBackup(lastDropped, formatRecoveryKey(key)), /cut short/);
});

test("compressible content is deflated and restores identically", async () => {
  const a = await createTestDb();
  setupProfile(a, { name: "Kwame", baseCurrency: "GHS" });
  const acc = createAccount(a, { name: "Cash", type: "cash", currency: "GHS", color: "primary", openingBalance: 0 });
  // Many similar rows: the export JSON is highly compressible.
  for (let i = 0; i < 200; i++) {
    createTransaction(a, { type: "expense", accountId: acc, amount: 10_00, note: "Lunch at the usual spot", occurredAt: "2026-10-01" });
  }
  const key = keyBytes();
  const file = makeEncryptedBackup(a, recoveryValuesOf(key), {});

  // The content inside the file is a raw-deflate stream, far smaller than
  // the plaintext JSON would be.
  const plainLen = JSON.stringify((await import("./backup")).exportBackup(a)).length;
  assert.ok(file.length < plainLen / 2, `compressed file (${file.length}) should be well under the JSON (${plainLen})`);

  const b = await createTestDb();
  restoreEncryptedBackup(b, file, formatRecoveryKey(key));
  assert.equal(listTransactions(b).length, 200);
});

test("raw DEFLATE round-trips through the content format", () => {
  const json = utf8Encode(JSON.stringify({ note: "the quick brown fox ".repeat(100) }));
  const deflated = deflateSync(json);
  assert.ok(deflated.length < json.length);
  const content = encodeBackupContent({ compression: "deflate-raw", json: deflated, syncMeta: utf8Encode('{"cursor":1}'), recovery: { pub: new Uint8Array(32).fill(1), auth: new Uint8Array(32).fill(2) } });
  const parsed = parseBackupContent(content);
  assert.equal(parsed.compression, "deflate-raw");
  assert.deepEqual(inflateSync(parsed.json), json);
  assert.equal(utf8Decode(parsed.syncMeta!), '{"cursor":1}');
  assert.deepEqual(parsed.recovery, { pub: new Uint8Array(32).fill(1), auth: new Uint8Array(32).fill(2) });
});

test("content written before the recovery field still parses", () => {
  const old = enc("pernce-backup-content-v1", "none", utf8Encode("{}"), null);
  const parsed = parseBackupContent(old);
  assert.equal(utf8Decode(parsed.json), "{}");
  assert.equal(parsed.syncMeta, null);
  assert.equal(parsed.recovery, null);
});

test("a bad compression tag is rejected", () => {
  // Hand-built content with an unknown compression value.
  const content = encodeBackupContent({ compression: "none", json: utf8Encode("{}"), syncMeta: null, recovery: null });
  const bad = new TextDecoder("latin1").decode(content).replace("none", "gzip!");
  assert.throws(() => parseBackupContent(new TextEncoder().encode(bad)), /compression/);
});

// Test vectors: a fixed recovery key, a counter random source and fixed
// content produce exactly these bytes. Mirrors docs/backup-format.md, and
// pins the file format, the AEAD and the recovery wrap against drift.
test("backup file test vector (docs/backup-format.md)", () => {
  let n = 0;
  setRandomSource((len) => Uint8Array.from({ length: len }, () => n++ & 0xff));
  try {
    const recoveryKey = new Uint8Array(32).fill(0x42);
    const content = encodeBackupContent({ compression: "none", json: utf8Encode('{"v":2}'), syncMeta: utf8Encode('{"cursor":7}'), recovery: null });
    const file = encryptBackupContent(content, recoveryValuesOf(recoveryKey), 1_765_000_000_000);
    assert.equal(toHex(file), VECTOR_FILE_HEX);

    const opened = openEncryptedBackup(file, formatRecoveryKey(recoveryKey));
    assert.equal(opened.json, '{"v":2}');
    assert.equal(opened.syncMeta, '{"cursor":7}');
    assert.equal(opened.createdAt, 1_765_000_000_000);
  } finally {
    setRandomSource((len) => webcrypto.getRandomValues(new Uint8Array(len)));
  }
});

test("a backup with a passkey opens with its PRF output or the recovery key (#37)", async () => {
  const a = await createTestDb();
  setupProfile(a, { name: "Ama", baseCurrency: "GHS" });
  createAccount(a, { name: "Wave", type: "mobile_money", currency: "XOF", color: "primary", openingBalance: 5000_00 });
  const key = keyBytes();
  const credentialId = keyBytes().subarray(0, 20);
  const salt = keyBytes();
  const prf = keyBytes();
  const passkey = passkeyValuesOf(credentialId, salt, prf);
  const file = makeEncryptedBackup(a, recoveryValuesOf(key), { passkey });

  assert.deepEqual(splitBackupFile(file).header.methods.map((m) => m.kind), ["recovery", "passkey"]);
  assert.deepEqual(backupPasskeyOf(file), { credentialId, prfSalt: salt });

  // A new device: the passkey alone restores it, and the recovery key still does.
  const b = await createTestDb();
  const restored = restoreEncryptedBackup(b, file, { prf });
  assert.deepEqual(listAccounts(b).map((x) => x.name), ["Wave"]);
  // It carries the recovery key's public values, so the new device's own
  // backups open with the same recovery key.
  assert.deepEqual(restored.recovery, recoveryValuesOf(key));
  assert.equal(JSON.parse(openEncryptedBackup(file, formatRecoveryKey(key)).json).profile.name, "Ama");

  // Another passkey's PRF output (or another salt's) doesn't open it.
  assert.throws(() => openEncryptedBackup(file, { prf: keyBytes() }), /passkey doesn't open/);
  assert.throws(() => openEncryptedBackup(file, { prf: new Uint8Array(16) }), /32 bytes/);

  // Without a passkey there is none to ask for, and PRF can't open it.
  const plain = makeEncryptedBackup(a, recoveryValuesOf(key));
  assert.equal(backupPasskeyOf(plain), null);
  assert.throws(() => openEncryptedBackup(plain, { prf }), /can't be opened with a passkey/);
});

test("the passkey entry's MAC is checked before anything is opened", async () => {
  const a = await createTestDb();
  const prf = keyBytes();
  const real = passkeyValuesOf(new Uint8Array([1, 2, 3]), keyBytes(), prf);
  // Sealed to the right public key, but MACed with a key that isn't the passkey's.
  const forged = { ...real, auth: keyBytes() };
  const file = makeEncryptedBackup(a, recoveryValuesOf(keyBytes()), { passkey: forged });
  assert.throws(() => openEncryptedBackup(file, { prf }), /passkey doesn't open/);
});

test("passkey backup test vector (docs/backup-format.md)", () => {
  let n = 0;
  setRandomSource((len) => Uint8Array.from({ length: len }, () => n++ & 0xff));
  try {
    const recoveryKey = new Uint8Array(32).fill(0x42);
    const prf = new Uint8Array(32).fill(0x50);
    const passkey = passkeyValuesOf(new Uint8Array(16).fill(0xc1), new Uint8Array(32).fill(0x5a), prf);
    assert.equal(toHex(passkey.pub), VECTOR_PASSKEY_PUB_HEX);
    const values = recoveryValuesOf(recoveryKey);
    const content = encodeBackupContent({ compression: "none", json: utf8Encode('{"v":2}'), syncMeta: null, recovery: { pub: values.recoveryPub, auth: values.recoveryAuth } });
    const file = encryptBackupContent(content, values, 1_765_000_000_000, passkey);
    assert.equal(toHex(file), VECTOR_PASSKEY_FILE_HEX);
    assert.equal(openEncryptedBackup(file, { prf }).json, '{"v":2}');
    assert.equal(openEncryptedBackup(file, formatRecoveryKey(recoveryKey)).json, '{"v":2}');
  } finally {
    setRandomSource((len) => webcrypto.getRandomValues(new Uint8Array(len)));
  }
});

// Raw DEFLATE of the ASCII string "pernce".repeat(8), pinned to guard
// against an fflate output change (docs/backup-format.md).
test("raw DEFLATE test vector (docs/backup-format.md)", () => {
  const input = utf8Encode("pernce".repeat(8));
  assert.equal(toHex(deflateSync(input)), VECTOR_DEFLATE_HEX);
  assert.deepEqual(inflateSync(deflateSync(input)), input);
});

const VECTOR_DEFLATE_HEX = "2b482dca4b4e259e0400";
const VECTOR_PASSKEY_PUB_HEX = "4d164ac38d0a000a98e40b23b67fdd9cd96ed4b0ae081d0238beb881578f6130";
const VECTOR_PASSKEY_FILE_HEX = "5045524e4345424b00000257000000107065726e63652d6261636b75702d763100000008000000000000000100000010000102030405060708090a0b0c0d0e0f000000080000019af232b20000000008000000000001000000000008000000000000000100000008000000000000009c00000010505152535455565758595a5b5c5d5e5f00000048606162636465666768696a6b6c6d6e6f7071727374757677cbcbea0e2ec8e9b68ccc4c679e93ce26cd79022d90c77126a0833d16f56a271e922710bb0f19a58fc50c97aeaf6919b7000000080000000000000002000000087265636f76657279000000887ea13ddfcbacd8a13542dece890886486fb8024d0d3cc7f95ed8bb4efad66b7398999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaff9d68fc623bdb47dc809fe93cb00d5d2ffbb9625be50575d2ea96c71ada4c038cadd397e3259d486d7331571b9474c92a01935874342095872f3f08615025ec4317b864aa7734b274dbba04f479f924e00000007706173736b6579000000e0000000187065726e63652d6261636b75702d706173736b65792d763100000010c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1000000205a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a000000883f3e5f6d86926c9c128cf84581574f96840d98ee5ab53b1ec3b76e2bb25b945ed0d1d2d3d4d5d6d7d8d9dadbdcdddedfe0e1e2e3e4e5e6e751a96e2b506b6657fb1377f70dd120f5cf738e114c53ff44d33759a8f4dd8832ecb7c2f1ce822b360fc9ddc1b898230d9ba4d4baa5258c779341428395bf37e31b4e0850828ab66cc698102a734189fba1b2d36b4941b2ab03374cdc231b8495ba91dd3b226ab5b3277bde38fa2f6b2ce5377ea64c73e33b21976c821c128b4c648c1458a542e6da33ddcf1b8166cd26625b74d445bd4b7c837b1e7f32c97e593f300f4853151e5b3e8de536eca94c92d4dd40649746fb14fe40bde2fecc9a0574a535f3d12c164084500f12284da349c99c81d838994854374e4bb99a77c6cc8cf60b514b68463da131fe2682518bd93341f56363b3b242169c303b";
const VECTOR_FILE_HEX = "5045524e4345424b00000168000000107065726e63652d6261636b75702d763100000008000000000000000100000010000102030405060708090a0b0c0d0e0f000000080000019af232b20000000008000000000001000000000008000000000000000100000008000000000000004300000010505152535455565758595a5b5c5d5e5f00000048606162636465666768696a6b6c6d6e6f7071727374757677cbcbea0e2ec8e9b68ccc4c679e93ce26cd79022d90c77126a0833d16f56a271e922710bb0f19a58fc50c97aeaf6919b7000000080000000000000001000000087265636f76657279000000887ea13ddfcbacd8a13542dece890886486fb8024d0d3cc7f95ed8bb4efad66b7398999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaff9d68fc623bdb47dc809fe93cb00d5d2ffbb9625be50575d2ea96c71ada4c038cadd397e3259d486d7331571b9474c92a01935874342095872f3f08615025ec4317b864aa7734b274dbba04f479f924ea1b2d36b4941b2ab03374cdc231b8495ba91dd3b226ab5b3277bde38fa2f6b2ce5377ea64c73e33b21976c821c128b4c648c18238721f6a840b2a449de23de450776167d151e00c982d780cd933a9635d57d1c";
