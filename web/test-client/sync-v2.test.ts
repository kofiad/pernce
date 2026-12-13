// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The real sync v2 client (mobile/src/sync/v2) against the real server (this
 * package's Hono app on in-memory libSQL), each device with its own
 * in-memory copy of the app's SQLite database (mobile's test-utils, on
 * node:sqlite). Covers the plan's phase 4 flows end to end: account, both
 * link modes with the join confirmation and Cancel, handoffs, removal and
 * rotation followed in the background, recovery, start over, tampering by
 * the server, the monthly rotation, and the state digest across senders
 * (#40: divergence, a batch dropped across a rotation, an old-key batch
 * moved after its rotation), and renewing keys after the device list has
 * expired (#81). Needs mobile's dependencies installed;
 * run with `pnpm run test:client` (CI: the verify job).
 */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../../mobile/src/data/test-utils";
import { getProfile, setupPlaceholderProfile, setupProfile, updateProfile } from "../../mobile/src/data/profile";
import { categories as categoriesTable, profile as profileTable } from "../../mobile/src/db/schema";
import { createAccount, listAccounts, updateAccount } from "../../mobile/src/data/accounts";
import type { DB } from "../../mobile/src/data/db";
import { newBoxKey, openFrom, sealTo, setRandomSource, type BoxKey } from "../../mobile/src/sync/keys";
import { SyncV2Api } from "../../mobile/src/sync/v2/api";
import type { AdminKey, DeviceKeys, V2Context, V2SecretStore } from "../../mobile/src/sync/v2/context";
import { rawSecretStore } from "../../mobile/src/sync/v2/rawDeviceKeys";
import { webCryptoSecretStore } from "../../mobile/src/lib/webDeviceKeys";
import * as acct from "../../mobile/src/sync/v2/account";
import { runSyncV2 } from "../../mobile/src/sync/v2/engine";
import { getCursor, getScheduledStartOverAt, getTrust, getV2State, getV2Status, handoffWanted, setScheduledStartOverAt, setV2State } from "../../mobile/src/sync/v2/store";
import { KeysExpired, KeysUntrusted } from "../../mobile/src/sync/v2/trust";
import { digestAt, getDigest, stateKnown } from "../../mobile/src/sync/v2/digest";
import { syncAccounts, syncBatches, syncDevices, syncHandoffChunks, syncHandoffs } from "../src/db/schema";
import { pruneSync } from "../src/cron";
import { testApp, type TestApp } from "../test/helpers";

setRandomSource((n) => webcrypto.getRandomValues(new Uint8Array(n)));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A phone's admin key: a separate X25519 key; `declined` stands in for the
 * user cancelling the OS unlock. The web's is its box key, opened without
 * asking. */
function phoneAdmin(): AdminKey & { declined: boolean; prompts: number } {
  let key: BoxKey | null = null;
  return {
    silent: false,
    declined: false,
    prompts: 0,
    async create() {
      key = newBoxKey();
      return key.pub;
    },
    async open(sealed, aad) {
      this.prompts++;
      if (this.declined || !key) return null;
      return openFrom(key, sealed, aad);
    },
    async clear() {
      key = null;
    },
  };
}

function webAdmin(getDevice: () => Promise<DeviceKeys | null>): AdminKey {
  return {
    silent: true,
    async create(boxPub) {
      return boxPub;
    },
    async open(sealed, aad) {
      const d = await getDevice();
      return d ? d.open(sealed, aad) : null;
    },
    async clear() {},
  };
}

/** A minimal in-memory IndexedDB, enough for webDeviceKeys.ts: one database
 * name per test device, so web devices use the real non-extractable
 * WebCrypto key store (Node has Ed25519 and X25519, not IndexedDB). Like
 * Safari's, it reads a record holding an X25519 key back as null. */
function installFakeIndexedDb() {
  const dbs = new Map<string, Map<string, unknown>>();
  let current = "default";
  let keepsX25519 = false;
  const hasX25519 = (v: unknown) => Object.values(v ?? {}).some((x) => x instanceof CryptoKey && x.algorithm.name === "X25519");
  const request = <T>(fn: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void; error?: unknown } = {};
    queueMicrotask(() => {
      req.result = fn();
      req.onsuccess?.();
    });
    return req;
  };
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
    open() {
      const name = current;
      if (!dbs.has(name)) dbs.set(name, new Map());
      const data = dbs.get(name)!;
      const db = {
        createObjectStore() {},
        close() {},
        transaction() {
          const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
            objectStore: () => ({
              get: (k: string) => request(() => (keepsX25519 || !hasX25519(data.get(k)) ? data.get(k) : null)),
              put: (v: unknown, k: string) => request(() => void data.set(k, v)),
              delete: (k: string) => request(() => void data.delete(k)),
            }),
          };
          setTimeout(() => tx.oncomplete?.(), 0);
          return tx;
        },
      };
      return request(() => db);
    },
  };
  return {
    use: (name: string) => void (current = name),
    record: () => dbs.get(current)?.get("device") as Record<string, CryptoKey | Uint8Array>,
    /** As Chrome and Firefox do. */
    keepX25519: (keeps: boolean) => void (keepsX25519 = keeps),
  };
}
const fakeIdb = installFakeIndexedDb();

type Device = { name: string; ctx: V2Context; db: DB; admin: AdminKey };

/** `ip`: the address the server's rate limits (shared by the whole file) see. */
async function device(t: TestApp, name: string, platform: "ios" | "android" | "web", ip?: string): Promise<Device> {
  const db = await createTestDb();
  setupProfile(db, { name, baseCurrency: "USD" });
  let secrets: V2SecretStore;
  if (platform === "web") {
    // Each web device gets its own key database; the store is selected per call.
    const store = webCryptoSecretStore((getDevice) => webAdmin(getDevice));
    const scoped = <T>(fn: () => Promise<T>) => {
      fakeIdb.use(name);
      return fn();
    };
    secrets = {
      admin: store.admin,
      getDevice: () => scoped(() => store.getDevice()),
      newDevice: async () => {
        const d = await scoped(() => store.newDevice());
        return { ...d, save: () => scoped(() => d.save()) };
      },
      clearDevice: () => scoped(() => store.clearDevice()),
    };
  } else {
    let json: string | null = null;
    secrets = rawSecretStore({ load: async () => json, save: async (j) => void (json = j) }, phoneAdmin());
  }
  const api: SyncV2Api = new SyncV2Api({
    baseUrl: () => "https://sync.test",
    signer: async () => {
      const d = await secrets.getDevice();
      return d ? { deviceId: d.deviceId, sign: (m) => d.sign(m) } : null;
    },
    fetch: ((url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (ip) headers.set("x-forwarded-for", ip);
      return t.app.request(url, { ...init, headers }, { SESSION_SECRET: "test-session-secret" });
    }) as typeof fetch,
    now: () => t.clock.now,
    // As the app wires it (src/lib/syncV2.ts): a scheduled start over (D6).
    onState: (state) => setScheduledStartOverAt(db, state.startOverAt ?? null),
  });
  const ctx: V2Context = { db, api, platform, deviceName: name, now: () => t.clock.now, secrets };
  return { name, ctx, db, admin: secrets.admin };
}

const names = (d: Device) => listAccounts(d.db).map((a) => a.name).sort();
async function sync(d: Device, foreground = true) {
  const r = await runSyncV2(d.ctx, { foreground });
  assert.ok(r.ok, `${d.name}: ${!r.ok ? r.error : ""}`);
  return r;
}

describe("sync v2 client against the real server", async () => {
  const t = await testApp();
  const email = "owner@example.com";
  const A = await device(t, "iPhone", "ios");
  const B = await device(t, "Chrome on Mac", "web");
  const C = await device(t, "Pixel", "android");
  let recoveryKey = "";

  test("web device keys are non-extractable WebCrypto keys; only the public halves leave", async () => {
    fakeIdb.use("keys-check");
    const store = webCryptoSecretStore((g) => webAdmin(g));
    const d = await store.newDevice();
    await d.save();
    const stored = await new Promise<Record<string, CryptoKey | Uint8Array>>((resolve) => {
      const req = (indexedDB as unknown as { open(): { onsuccess?: () => void; result: { transaction(): { objectStore(): { get(k: string): { onsuccess?: () => void; result: Record<string, CryptoKey> } } } } } }).open();
      req.onsuccess = () => {
        // eslint-disable-next-line no-restricted-syntax -- IndexedDB's transaction, not D1's
        const g = req.result.transaction().objectStore().get("device");
        g.onsuccess = () => resolve(g.result);
      };
    });
    for (const k of ["sign", "bundle"]) assert.equal((stored[k] as CryptoKey).extractable, false, k);
    assert.ok(stored.box instanceof Uint8Array, "the X25519 key is stored sealed");
    await assert.rejects(webcrypto.subtle.exportKey("raw", stored.sign as CryptoKey));
    assert.equal((stored.signPub as Uint8Array).length, 32);
    // The bundle at rest round-trips under the AES-GCM key.
    const sealed = await d.sealAtRest(new Uint8Array([1, 2, 3]));
    assert.deepEqual(await d.openAtRest(sealed), new Uint8Array([1, 2, 3]));
  });

  test("web device keys survive a reload, in Safari too, and so do keys saved by earlier versions", async () => {
    fakeIdb.use("reload-check");
    const load = () => webCryptoSecretStore((g) => webAdmin(g)).getDevice(); // a new page: nothing cached
    const d = await webCryptoSecretStore((g) => webAdmin(g)).newDevice();
    await d.save();
    const aad = new Uint8Array([7]);
    const sealed = sealTo(d.boxPub, new Uint8Array([4, 5, 6]), aad);
    const again = await load();
    assert.equal(again?.deviceId, d.deviceId);
    assert.deepEqual(await again!.open(sealed, aad), new Uint8Array([4, 5, 6]));

    // Earlier versions stored the X25519 key itself, which Chrome keeps.
    const old = (await webcrypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"])) as CryptoKeyPair;
    const record = fakeIdb.record();
    record.box = old.privateKey;
    record.boxPub = new Uint8Array(await webcrypto.subtle.exportKey("raw", old.publicKey));
    assert.equal(await load(), null, "lost in Safari: link again");
    fakeIdb.keepX25519(true);
    const kept = await load();
    fakeIdb.keepX25519(false);
    assert.deepEqual(await kept!.open(sealTo(record.boxPub, new Uint8Array([8]), aad), aad), new Uint8Array([8]));
  });

  test("create an account: the first device syncs its local data in batches", async () => {
    createAccount(A.db, { name: "Checking", type: "bank", currency: "USD", color: "primary", openingBalance: 100_00 });
    await acct.startCreateAccount(A.ctx, email);
    ({ recoveryKey } = await acct.finishCreateAccount(A.ctx, email, t.lastCode(email)));
    assert.match(recoveryKey, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){12}$/);
    assert.equal(getV2State(A.db), "on");
    const r = await sync(A);
    assert.ok(r.pushed >= 1);
    assert.ok((await t.db.select().from(syncBatches)).length >= 1);
    assert.equal(getV2Status(A.db).outbox, 0);
  });

  test("link, mode 1: the web shows the code, the phone approves, the web confirms and gets the history", async () => {
    createAccount(B.db, { name: "Web wallet", type: "cash", currency: "USD", color: "accent-teal", openingBalance: 0 });
    const { qr, pending } = await acct.startLink(B.ctx);
    const req = await acct.readScannedRequest(A.ctx, qr);
    assert.equal(req.req.name, "Chrome on Mac");
    const prompts = (A.admin as ReturnType<typeof phoneAdmin>).prompts;
    await acct.approveLink(A.ctx, req);
    assert.equal((A.admin as ReturnType<typeof phoneAdmin>).prompts, prompts + 1, "approving needs the phone's unlock");
    const approved = await acct.pollLink(B.ctx, pending);
    assert.ok(approved);
    assert.equal(approved.accountEmail, email);
    await acct.confirmJoin(B.ctx, approved);
    await sync(B);
    assert.deepEqual(names(B), ["Checking", "Web wallet"]);
    await sync(A);
    assert.deepEqual(names(A), ["Checking", "Web wallet"]);
  });

  test("edits flow both ways", async () => {
    const id = listAccounts(B.db).find((a) => a.name === "Checking")!.id;
    updateAccount(B.db, id, { name: "Main checking", type: "bank", currency: "USD", color: "primary", openingBalance: 100_00 });
    await sync(B);
    await sync(A);
    assert.ok(names(A).includes("Main checking"));
  });

  test("link, mode 2: the phone scans the web's offer, both show the same code", async () => {
    const offer = await acct.offerLink(B.ctx);
    const pending = await acct.joinScannedOffer(C.ctx, offer.qr);
    const seen = await acct.pollOffer(B.ctx, offer);
    assert.ok(seen && pending.matchingCode);
    assert.equal(seen.matchingCode, pending.matchingCode);
    await acct.approveLink(B.ctx, seen);
    const approved = await acct.pollLink(C.ctx, pending);
    assert.ok(approved);
    await acct.confirmJoin(C.ctx, approved);
    await sync(C);
    assert.deepEqual(names(C), ["Main checking", "Web wallet"]);
  });

  test("Cancel at 'Join the account of …?' uploads nothing and takes the device out", async () => {
    const D = await device(t, "Stranger", "android");
    createAccount(D.db, { name: "Private", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    const { qr, pending } = await acct.startLink(D.ctx);
    await acct.approveLink(B.ctx, await acct.readScannedRequest(B.ctx, qr));
    const approved = await acct.pollLink(D.ctx, pending);
    assert.ok(approved);
    await acct.cancelJoin(D.ctx, approved);
    const devices = await acct.listDevices(B.ctx);
    assert.ok(!devices.some((d) => d.name === "Stranger"));
    await sync(B);
    assert.ok(!names(B).includes("Private"));
  });

  test("a phone that declines the unlock can't approve or remove", async () => {
    (A.admin as ReturnType<typeof phoneAdmin>).declined = true;
    await assert.rejects(acct.removeDevices(A.ctx, [C.ctx.db ? (await acct.listDevices(A.ctx)).find((d) => d.name === "Pixel")!.id : ""]), /unlock/);
    (A.admin as ReturnType<typeof phoneAdmin>).declined = false;
  });

  test("remove a device: it's out at once, keys rotate, the others follow in the background", async () => {
    const pixel = (await acct.listDevices(A.ctx)).find((d) => d.name === "Pixel")!;
    const res = await acct.removeDevices(A.ctx, [pixel.id]);
    assert.ok(res.recoveryKey, "a new recovery key by default");
    recoveryKey = res.recoveryKey!;
    const r = await runSyncV2(C.ctx, { foreground: true });
    assert.equal(r.ok, false);
    assert.equal(getV2State(C.db), "removed");
    // B adopts the rotation without opening the seed (background run).
    const before = getTrust(B.db)!.keyVersion;
    await sync(B, false);
    assert.equal(getTrust(B.db)!.keyVersion, before + 1);
    createAccount(B.db, { name: "After rotation", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(B, false);
    await sync(A);
    assert.ok(names(A).includes("After rotation"));
  });

  test("a device away past the relay window catches up through a handoff from another device", async () => {
    const G = await device(t, "Old tablet", "android");
    const { qr, pending } = await acct.startLink(G.ctx);
    await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
    await acct.confirmJoin(G.ctx, (await acct.pollLink(G.ctx, pending))!);
    await sync(G);
    createAccount(A.db, { name: "While away", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A);
    await sync(A); // pulls its own batch back: A is caught up
    // The relay pruned everything G hadn't pulled.
    const [account] = await t.db.select().from(syncAccounts);
    await t.db.update(syncAccounts).set({ prunedSeq: account.seq });
    try {
      const away = await runSyncV2(G.ctx, { foreground: true });
      assert.equal(away.ok, false, "the expired cursor is reported");
      const answered = await sync(A); // answers the handoff request
      assert.equal(answered.handoffs, 1);
      await sync(G); // imports it, then pulls on
      assert.ok(names(G).includes("While away"));
    } finally {
      await t.db.update(syncAccounts).set({ prunedSeq: 0 });
    }
  });

  test("a handoff that races a local edit merges by last-writer-wins to the same result on both sides", async () => {
    const racer = await device(t, "Racer", "android");
    const raceId = createAccount(A.db, { name: "Race", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A);
    const { qr, pending } = await acct.startLink(racer.ctx);
    await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
    await acct.confirmJoin(racer.ctx, (await acct.pollLink(racer.ctx, pending))!);
    await sync(racer);
    assert.ok(names(racer).includes("Race"));
    await sync(A); // pulls racer's own batch back: A is caught up, ready to hand off at this seq
    // Something the tablet misses, so it really falls behind what's pruned.
    createAccount(A.db, { name: "Missed by the tablet", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A);

    const nameOf = (d: Device) => listAccounts(d.db, { includeArchived: true }).find((a) => a.id === raceId)!.name;
    const [account] = await t.db.select().from(syncAccounts);
    await t.db.update(syncAccounts).set({ prunedSeq: account.seq });
    try {
      const away = await runSyncV2(racer.ctx, { foreground: true });
      assert.equal(away.ok, false, "the tablet's cursor expired");
      assert.equal((await sync(A)).handoffs, 1, "the phone answers with a snapshot taken before the race");
      // Only now, with the snapshot already carrying the old name, does the
      // tablet make its own later edit: the handoff import must not clobber it.
      updateAccount(racer.db, raceId, { name: "Race (tablet)", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
      await sync(racer); // imports the snapshot (older), keeps its newer edit, pushes it
      await sync(A); // pulls the tablet's winning edit
    } finally {
      await t.db.update(syncAccounts).set({ prunedSeq: 0 });
    }
    assert.equal(nameOf(racer), "Race (tablet)");
    assert.equal(nameOf(A), "Race (tablet)", "the later edit won on both sides");
    assert.deepEqual(names(A), names(racer));
  });

  test("a handoff blob the server tampers with is rejected by its hash, and a fresh one still catches the device up", async () => {
    const away = await device(t, "Lost tablet", "android");
    const { qr, pending } = await acct.startLink(away.ctx);
    await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
    await acct.confirmJoin(away.ctx, (await acct.pollLink(away.ctx, pending))!);
    await sync(away);
    createAccount(A.db, { name: "Made while away", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A);
    await sync(A); // caught up

    const [account] = await t.db.select().from(syncAccounts);
    await t.db.update(syncAccounts).set({ prunedSeq: account.seq });
    try {
      assert.equal((await runSyncV2(away.ctx, { foreground: true })).ok, false, "the cursor expired");
      assert.equal((await sync(A)).handoffs, 1, "the phone posts the handoff blob");
      // The server flips a byte of the blob it holds for this device.
      const awayId = getV2Status(away.db).account!.deviceId;
      const [h] = await t.db.select().from(syncHandoffs).where(eq(syncHandoffs.targetDeviceId, awayId));
      const [chunk] = await t.db.select().from(syncHandoffChunks).where(eq(syncHandoffChunks.handoffId, h.id));
      const bytes = Buffer.from(chunk.data, "base64");
      bytes[0] ^= 1;
      await t.db
        .update(syncHandoffChunks)
        .set({ data: bytes.toString("base64") })
        .where(and(eq(syncHandoffChunks.handoffId, chunk.handoffId), eq(syncHandoffChunks.n, chunk.n)));
      assert.equal((await runSyncV2(away.ctx, { foreground: true })).ok, false, "the tampered blob doesn't open: still away");
      assert.ok(!names(away).includes("Made while away"), "nothing from the forged blob was applied");
      // The device asked again; a fresh, untampered handoff catches it up.
      assert.equal((await sync(A)).handoffs, 1, "the phone answers once more");
      await sync(away);
      assert.ok(names(away).includes("Made while away"), "the good blob was imported and verified");
      assert.equal((await t.db.select().from(syncHandoffs).where(eq(syncHandoffs.targetDeviceId, awayId))).length, 0, "the imported blob was deleted on acknowledgement");
    } finally {
      await t.db.update(syncAccounts).set({ prunedSeq: 0 });
    }
  });

  test("a forged head report is caught as a fork; an older list is refused as a rollback", async () => {
    const E = await device(t, "Checker", "web");
    const { qr, pending } = await acct.startLink(E.ctx);
    await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
    await acct.confirmJoin(E.ctx, (await acct.pollLink(E.ctx, pending))!);
    await sync(E, false);
    const aId = getV2Status(A.db).account!.deviceId;
    const [aRow] = await t.db.select().from(syncDevices).where(eq(syncDevices.id, aId));
    await t.db.update(syncDevices).set({ headChain: Buffer.alloc(32, 7).toString("base64") }).where(eq(syncDevices.id, aId));
    await assert.rejects(acct.listDevices(E.ctx), /disagrees/);
    assert.deepEqual(getV2Status(E.db).untrusted, { kind: "fork", deviceId: aId });
    await t.db.update(syncDevices).set({ headChain: aRow.headChain }).where(eq(syncDevices.id, aId));

    const [before] = await t.db.select().from(syncAccounts);
    const offer = await acct.offerLink(A.ctx);
    const F = await device(t, "Phone F", "ios");
    await acct.joinScannedOffer(F.ctx, offer.qr);
    await acct.approveLink(A.ctx, (await acct.pollOffer(A.ctx, offer))!);
    await acct.listDevices(E.ctx); // E sees the newer list
    await t.db.update(syncAccounts).set({ deviceList: before.deviceList, deviceListSig: before.deviceListSig, listVersion: before.listVersion });
    await assert.rejects(acct.listDevices(E.ctx), /don't check out/);
    assert.match(JSON.stringify(getV2Status(E.db).untrusted), /rollback/);
  });

  test("a batch the server tampers with stops sync in keys_untrusted", async () => {
    createAccount(A.db, { name: "Tamper target", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A);
    const [last] = (await t.db.select().from(syncBatches)).sort((x, y) => y.seq - x.seq);
    const bytes = Buffer.from(last.ciphertext, "base64");
    bytes[bytes.length - 1] ^= 1;
    await t.db.update(syncBatches).set({ ciphertext: bytes.toString("base64") }).where(eq(syncBatches.seq, last.seq));
    const r = await runSyncV2(B.ctx, { foreground: false });
    assert.equal(r.ok, false);
    assert.equal(getV2State(B.db), "keys_untrusted");
    assert.equal(getV2Status(B.db).untrusted?.kind, "record");
    // Put it back, so later devices don't trip over it.
    await t.db.update(syncBatches).set({ ciphertext: last.ciphertext }).where(eq(syncBatches.seq, last.seq));
  });

  test("recover with email and the recovery key, logging every other device out", async () => {
    const R = await device(t, "New iPhone", "ios");
    await acct.startRecovery(R.ctx, email);
    await acct.finishRecovery(R.ctx, email, t.lastCode(email), recoveryKey, { logOutOthers: true });
    assert.equal(getV2State(R.db), "on");
    const devices = await acct.listDevices(R.ctx);
    assert.deepEqual(devices.map((d) => d.name), ["New iPhone"]);
    const r = await runSyncV2(A.ctx, { foreground: true });
    assert.equal(r.ok, false);
    assert.equal(getV2State(A.db), "removed");
    // The recovered device rotated after catching up.
    assert.ok(getTrust(R.db)!.keyVersion > getTrust(A.db)!.keyVersion);
  });

  test("a wrong recovery key opens nothing", async () => {
    const X = await device(t, "Thief", "ios");
    t.clock.now += 61_000;
    await acct.startRecovery(X.ctx, email);
    await assert.rejects(acct.finishRecovery(X.ctx, email, t.lastCode(email), "0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000"), /doesn't open/);
  });

  let webDevice: Device | null = null;
  test("monthly rotation: a web device renews 30-day-old keys in the foreground", async () => {
    const W = await device(t, "Firefox", "web");
    // Link W from the recovered device.
    const recovered = await device(t, "Recovered again", "ios");
    t.clock.now += 61_000;
    await acct.startRecovery(recovered.ctx, email);
    await acct.finishRecovery(recovered.ctx, email, t.lastCode(email), recoveryKey, { logOutOthers: false });
    const { qr, pending } = await acct.startLink(W.ctx);
    await acct.approveLink(recovered.ctx, await acct.readScannedRequest(recovered.ctx, qr));
    await acct.confirmJoin(W.ctx, (await acct.pollLink(W.ctx, pending))!);
    await sync(W);
    const before = getTrust(W.db)!.keyVersion;
    t.clock.now += 31 * DAY;
    await sync(W, true);
    assert.equal(getTrust(W.db)!.keyVersion, before + 1);
    webDevice = W;
  });

  let started: Device | null = null;
  test("start over: the old devices get account_reset; the new one syncs its local data", async () => {
    const S = await device(t, "Fresh phone", "ios");
    createAccount(S.db, { name: "Kept locally", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await acct.requestStartOver(S.ctx, email);
    // S knows nothing about the account: the server names the key version.
    const res = await acct.finishStartOver(S.ctx, email, lastStartOverCode(t, email));
    assert.ok("recoveryKey" in res && res.recoveryKey, "no delay on this server: it runs at once");
    await sync(S);
    assert.ok(names(S).includes("Kept locally"));
    const r = await runSyncV2(B.ctx, { foreground: true });
    assert.equal(r.ok, false);
    const W = webDevice!;
    assert.equal((await runSyncV2(W.ctx, { foreground: true })).ok, false);
    assert.equal(getV2State(W.db), "account_reset");
    started = S;
  });

  test("after a start over, a reset device links again and gets the new account's data", async () => {
    const S = started!;
    const W = webDevice!;
    // What "Link again" does on the reset device: forget the old account's
    // marks (its trust is for the old key chain), then link.
    await acct.forget(W.ctx);
    const { qr, pending } = await acct.startLink(W.ctx);
    await acct.approveLink(S.ctx, await acct.readScannedRequest(S.ctx, qr));
    await acct.confirmJoin(W.ctx, (await acct.pollLink(W.ctx, pending))!);
    await sync(W);
    assert.equal(getV2State(W.db), "on");
    assert.equal(getTrust(W.db)!.accountPub, getTrust(S.db)!.accountPub);
    assert.ok(names(W).includes("Kept locally"));
    createAccount(W.db, { name: "After relink", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(W);
    await sync(S);
    assert.ok(names(S).includes("After relink"));
  });

  test("with a start-over delay (D6): a linked device sees it and cancels; otherwise the requester finishes it later", async () => {
    t.ctx.config.startOverDelayMs = 72 * HOUR;
    try {
      const owner = "dora@example.com";
      const P = await device(t, "Dora's phone", "ios");
      await acct.startCreateAccount(P.ctx, owner);
      await acct.finishCreateAccount(P.ctx, owner, t.lastCode(owner));
      await sync(P);

      // Someone with only the email schedules a start over.
      const X = await device(t, "Thief", "android");
      await acct.requestStartOver(X.ctx, owner);
      const scheduled = await acct.finishStartOver(X.ctx, owner, lastStartOverCode(t, owner));
      assert.ok("scheduled" in scheduled && scheduled.startOverAt === t.clock.now + 72 * HOUR);
      assert.equal(acct.pendingStartOver(X.ctx)?.startOverAt, scheduled.startOverAt);
      assert.equal(getV2State(X.db), null, "the requester isn't in any account yet");

      // The owner's phone learns of it on its next sync, and cancels it.
      await sync(P);
      assert.equal(getScheduledStartOverAt(P.db), scheduled.startOverAt);
      await acct.cancelPendingStartOver(P.ctx);
      await sync(P);
      assert.equal(getScheduledStartOverAt(P.db), null);
      t.clock.now += 73 * HOUR;
      await assert.rejects(acct.continueStartOver(X.ctx), (e: Error & { code?: string }) => e.code === "start_over_cancelled");
      assert.equal(acct.pendingStartOver(X.ctx), null, "the cancelled start over is forgotten");
      await sync(P);
      assert.equal(getV2State(P.db), "on");

      // The real owner, who lost everything, waits it out on a new phone.
      const N = await device(t, "Dora's new phone", "ios");
      createAccount(N.db, { name: "On the new phone", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
      await acct.requestStartOver(N.ctx, owner);
      const later = await acct.finishStartOver(N.ctx, owner, lastStartOverCode(t, owner));
      assert.ok("scheduled" in later);
      const early = await acct.continueStartOver(N.ctx);
      assert.ok("scheduled" in early, "too early: still waiting");
      t.clock.now += 72 * HOUR + 1;
      const done = await acct.continueStartOver(N.ctx);
      assert.ok("recoveryKey" in done && /^[0-9A-Z]{4}(-[0-9A-Z]{4}){12}$/.test(done.recoveryKey));
      assert.equal(acct.pendingStartOver(N.ctx), null);
      assert.equal(getV2State(N.db), "on");
      await sync(N);
      assert.ok(names(N).includes("On the new phone"));
      const r = await runSyncV2(P.ctx, { foreground: true });
      assert.equal(r.ok, false);
      assert.equal(getV2State(P.db), "account_reset");
    } finally {
      t.ctx.config.startOverDelayMs = 0;
    }
  });
});

/** A fresh server with the account on `devices[0]` and the others linked
 * to it (mode 1), everyone synced twice so all are caught up. */
async function group(t: TestApp, specs: [string, "ios" | "android" | "web"][]): Promise<Device[]> {
  const email = "digest@example.com";
  const ds: Device[] = [];
  for (const [name, platform] of specs) ds.push(await device(t, name, platform));
  await acct.startCreateAccount(ds[0].ctx, email);
  await acct.finishCreateAccount(ds[0].ctx, email, t.lastCode(email));
  await sync(ds[0]);
  for (const d of ds.slice(1)) {
    const { qr, pending } = await acct.startLink(d.ctx);
    await acct.approveLink(ds[0].ctx, await acct.readScannedRequest(ds[0].ctx, qr));
    await acct.confirmJoin(d.ctx, (await acct.pollLink(d.ctx, pending))!);
    await sync(ds[0]); // answers the new device's handoff request
    await sync(d);
  }
  for (let round = 0; round < 2; round++) for (const d of ds) await sync(d);
  return ds;
}

const deviceId = (d: Device) => getV2Status(d.db).account!.deviceId;
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

describe("state digest across senders (#40)", () => {
  test("devices at the same seq report the same digest; one that saw one more row is found diverged and re-syncs", async () => {
    const t = await testApp();
    const [A, B, C] = await group(t, [
      ["iPhone", "ios"],
      ["Chrome", "web"],
      ["Pixel", "android"],
    ]);
    for (const d of [A, B, C]) assert.ok(stateKnown(d.db), `${d.name} knows its state (a linked device from its handoff)`);
    await sync(A);
    await sync(B);
    await sync(A);
    const heads = await t.db.select().from(syncDevices);
    const [ha, hb] = [A, B].map((d) => heads.find((h) => h.id === deviceId(d))!);
    assert.equal(ha.headAppliedSeq, hb.headAppliedSeq);
    assert.equal(ha.headDigest, hb.headDigest, "equal digests at equal seq");
    assert.notEqual(ha.headDigest, b64(new Uint8Array(128)), "a real digest");
    assert.equal(ha.headDigest, b64(getDigest(A.db)));

    // C's batch reaches B, then the server drops it: A never sees it.
    createAccount(C.db, { name: "Hidden from A", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(C);
    await sync(B);
    assert.ok(names(B).includes("Hidden from A"));
    const [hidden] = (await t.db.select().from(syncBatches)).sort((x, y) => y.seq - x.seq);
    await t.db.delete(syncBatches).where(eq(syncBatches.seq, hidden.seq));
    createAccount(A.db, { name: "From A", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A); // pushes
    await sync(B); // pulls A's batch: B and A are now at the same seq
    assert.equal(getCursor(A.db) <= getCursor(B.db), true);
    const ra = await runSyncV2(A.ctx, { foreground: true });
    const rb = await runSyncV2(B.ctx, { foreground: true });
    assert.equal(getCursor(A.db), getCursor(B.db));
    assert.ok(!ra.ok && /differs/.test(ra.error), `A: ${JSON.stringify(ra)}`);
    assert.ok(!rb.ok && /differs/.test(rb.error), `B: ${JSON.stringify(rb)}`);
    // Only the device with the higher id asks to re-sync, so they can't swap.
    const [high, low] = deviceId(A) > deviceId(B) ? [A, B] : [B, A];
    assert.equal(handoffWanted(high.db), true);
    assert.equal(handoffWanted(low.db), false);
    assert.equal(getV2State(high.db), "on", "a divergence isn't keys_untrusted");

    // The other one answers the request, and still reports the divergence
    // until the re-sync lands.
    const answered = await runSyncV2(low.ctx, { foreground: true });
    assert.ok(!answered.ok && /fetching a fresh copy/.test(answered.error));
    const handoffs = await t.db.select().from(syncHandoffs);
    assert.deepEqual(
      handoffs.map((h) => [h.sourceDeviceId, h.targetDeviceId]),
      [[deviceId(low), deviceId(high)]],
    );
    await sync(high); // imports the handoff (and pushes any row the relay never carried)
    assert.equal(handoffWanted(high.db), false);
    for (let round = 0; round < 2; round++) for (const d of [high, low]) await sync(d);
    assert.equal(getCursor(A.db), getCursor(B.db));
    assert.deepEqual(getDigest(A.db), getDigest(B.db), "converged");
    for (const d of [A, B]) assert.ok(names(d).includes("Hidden from A") && names(d).includes("From A"), `${d.name}: ${names(d)}`);
  });

  test("a server that drops one sender's batch across a rotation is caught by the rotation's digest", async () => {
    const t = await testApp();
    const [A, B] = await group(t, [
      ["iPhone", "ios"],
      ["Chrome", "web"],
    ]);
    createAccount(B.db, { name: "Dropped for A", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(B); // pushes
    await sync(B); // pulls it back: B's state has it
    const [dropped] = (await t.db.select().from(syncBatches)).sort((x, y) => y.seq - x.seq);
    await t.db.delete(syncBatches).where(eq(syncBatches.seq, dropped.seq));
    createAccount(A.db, { name: "Later from A", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A);
    const before = getTrust(A.db)!.keyVersion;
    await acct.rotate(A.ctx); // commits to a state without B's row
    assert.equal(getTrust(A.db)!.keyVersion, before + 1);
    assert.ok(!digestAt(B.db, getCursor(B.db), getCursor(B.db))!.every((x) => x === 0));

    const r = await runSyncV2(B.ctx, { foreground: false });
    assert.equal(r.ok, false);
    assert.equal(getV2State(B.db), "keys_untrusted");
    assert.match(getV2Status(B.db).untrusted && "detail" in getV2Status(B.db).untrusted! ? (getV2Status(B.db).untrusted as { detail: string }).detail : "", /renewed key version 1/);
  });

  test("an old-key batch the server moves after its rotation is refused", async () => {
    const t = await testApp();
    const [A, B] = await group(t, [
      ["iPhone", "ios"],
      ["Chrome", "web"],
    ]);
    createAccount(B.db, { name: "Under key 1", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(B);
    await sync(A);
    await acct.rotate(A.ctx);
    // A device that joins after the rotation never sees its transition:
    // its handoff's seq bounds the old versions instead.
    const D = await device(t, "Late tablet", "android");
    const { qr, pending } = await acct.startLink(D.ctx);
    await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
    await acct.confirmJoin(D.ctx, (await acct.pollLink(D.ctx, pending))!);
    await sync(A);
    await sync(D);
    assert.equal(getTrust(D.db)!.keyVersion, 2);
    assert.ok(names(D).includes("Under key 1"));

    const [old] = (await t.db.select().from(syncBatches)).filter((b) => b.keyVersion === 1).sort((x, y) => y.seq - x.seq);
    const [account] = await t.db.select().from(syncAccounts);
    // Valid ciphertext under key version 1, numbered after the rotation.
    await t.db.insert(syncBatches).values({ ...old, seq: account.seq + 1 });
    await t.db.update(syncAccounts).set({ seq: account.seq + 1 });
    for (const d of [B, D]) {
      const r = await runSyncV2(d.ctx, { foreground: false });
      assert.equal(r.ok, false, d.name);
      assert.equal(getV2State(d.db), "keys_untrusted", d.name);
      assert.match(JSON.stringify(getV2Status(d.db).untrusted), /after that version was renewed/, d.name);
    }
  });
});

function lastStartOverCode(t: TestApp, email: string): string {
  const mail = t.outbox.filter((m) => m.to === email && /start-over code/.test(m.message.subject)).at(-1);
  return /\b(\d{6})\b/.exec(mail?.message.text ?? "")?.[1] ?? "";
}

// A run that posts several batches pulls them all back on the next one.
test("devices that each bring a history of several batches keep syncing and end up the same", async () => {
  const t = await testApp();
  const email = "long-history@example.com";
  const A = await device(t, "Long iPhone", "ios", "203.0.113.7");
  const B = await device(t, "Long Safari", "web", "203.0.113.7");
  const add = (d: Device, n: number, label: string) => {
    for (let i = 0; i < n; i++) createAccount(d.db, { name: `${label} ${i}`, type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  };
  add(A, 250, "phone");
  add(B, 250, "web");

  await acct.startCreateAccount(A.ctx, email);
  await acct.finishCreateAccount(A.ctx, email, t.lastCode(email));
  assert.ok((await sync(A)).pushed > 1, "more than one batch in the run");
  await sync(A);

  const { qr, pending } = await acct.startLink(B.ctx);
  await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
  const approved = await acct.pollLink(B.ctx, pending);
  assert.ok(approved);
  await acct.confirmJoin(B.ctx, approved);
  assert.ok((await sync(B)).pushed > 1, "more than one batch in the run");
  for (const d of [B, A, B]) await sync(d);

  assert.equal(names(A).length, 500);
  assert.deepEqual(names(A), names(B));
  assert.equal(getCursor(A.db), getCursor(B.db));
  assert.deepEqual(getDigest(A.db), getDigest(B.db));
});

// Two browsers and no phone (#77): the second joins with the recovery key,
// after the relay has deleted everything the first one sent.
describe("a second browser joins with the recovery key, keeping the first", async () => {
  async function twoBrowsers(tag: string, ip: string) {
    const t = await testApp();
    const email = `${tag}@example.com`;
    const A = await device(t, `${tag} A`, "web", ip);
    createAccount(A.db, { name: "Old savings", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await acct.startCreateAccount(A.ctx, email);
    const { recoveryKey } = await acct.finishCreateAccount(A.ctx, email, t.lastCode(email));
    await sync(A);
    await sync(A);
    const join = async (name: string) => {
      const d = await device(t, name, "web", ip);
      t.clock.now += 61_000;
      await acct.startRecovery(d.ctx, email);
      await acct.finishRecovery(d.ctx, email, t.lastCode(email), recoveryKey, { logOutOthers: false });
      return d;
    };
    /** What "Link again", then "Use your recovery key" do on a device whose keys are gone. */
    const rejoin = async (d: Device, replaces: string) => {
      await acct.forget(d.ctx);
      t.clock.now += 61_000;
      await acct.startRecovery(d.ctx, email);
      await acct.finishRecovery(d.ctx, email, t.lastCode(email), recoveryKey, { logOutOthers: false, replaces });
    };
    return { t, A, join, rejoin };
  }
  /** Returns the device's old id. */
  const loseKeys = async (d: Device) => {
    await d.ctx.secrets.clearDevice();
    assert.equal((await runSyncV2(d.ctx, { foreground: true })).ok, false);
    assert.equal(getV2State(d.db), "needs_link");
    return getV2Status(d.db).account!.deviceId;
  };
  const expire = async (t: TestApp, days = 40) => {
    t.clock.now += days * DAY;
    await pruneSync(t.ctx);
    assert.equal((await t.db.select().from(syncBatches)).length, 0, "the relay kept nothing");
  };

  test("history older than the relay's 30 days arrives once the first browser syncs", async () => {
    const { t, A, join } = await twoBrowsers("both-kept", "203.0.113.21");
    await expire(t);
    const B = await join("both-kept B");
    createAccount(B.db, { name: "Made on B", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(B);
    assert.ok(getV2Status(B.db).awaitingHistory, "B says it's waiting");
    assert.ok(!names(B).includes("Old savings"));

    const answered = await sync(A);
    assert.equal(answered.handoffs, 1, "A answers at its next sync");
    for (const d of [B, A, B, A]) await sync(d);
    assert.ok(!getV2Status(B.db).awaitingHistory);
    assert.deepEqual(names(B), ["Made on B", "Old savings"]);
    assert.deepEqual(names(A), names(B));
    assert.deepEqual(getDigest(A.db), getDigest(B.db));
    for (const d of [A, B]) assert.equal(getV2State(d.db), "on", `${d.name} is still linked`);
    assert.equal((await acct.listDevices(B.ctx)).length, 2);
  });

  test("a change from the first browser that comes before its history is no error", async () => {
    const { t, A, join } = await twoBrowsers("change-first", "203.0.113.22");
    await expire(t);
    const B = await join("change-first B");
    await sync(B);
    // A hands nothing over yet: another device's claim is in progress.
    await t.db.update(syncDevices).set({ handoffRequestedAt: null });
    createAccount(A.db, { name: "New on A", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    assert.equal((await sync(A)).handoffs, 0);
    await sync(B); // fails with "Some changes from another device are missing" without the fix
    assert.deepEqual(names(B), ["New on A"]);
    // B's request was lost with the claim: it asks again, and A answers.
    assert.equal((await sync(A)).handoffs, 1);
    await sync(B);
    assert.deepEqual(names(B), ["New on A", "Old savings"]);
  });

  test("the new browser always has a profile, even when its own is settled away before the account's arrives", async () => {
    const { t, A, join } = await twoBrowsers("no-profile", "203.0.113.27");
    await expire(t);
    const B = await join("no-profile B");
    B.db.delete(profileTable).run();
    setupPlaceholderProfile(B.db, { name: "Placeholder", baseCurrency: "USD" });
    await sync(B);
    // A keeps its own profile and says so, but no handoff gets through.
    await t.db.update(syncDevices).set({ handoffRequestedAt: null });
    assert.equal((await sync(A)).handoffs, 0);
    await sync(B);
    assert.equal(getProfile(B.db)?.name, "Placeholder", "without one, the app would go back to first-run setup");
    for (const d of [A, B, A, B]) await sync(d);
    for (const d of [A, B]) assert.equal(getProfile(d.db)?.name, "no-profile A", d.name);
    assert.deepEqual(getDigest(A.db), getDigest(B.db));
  });

  test("with everything still on the relay there is nothing to wait for", async () => {
    const { join } = await twoBrowsers("young", "203.0.113.23");
    const B = await join("young B");
    await sync(B);
    assert.ok(!getV2Status(B.db).awaitingHistory);
    assert.deepEqual(names(B), ["Old savings"]);
    assert.ok(stateKnown(B.db));
  });

  test("a browser closed right after its own upload isn't 'away too long' a month later", async () => {
    const { t, A } = await twoBrowsers("closed-early", "203.0.113.25");
    createAccount(A.db, { name: "Last thing typed", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A); // uploads it, and the browser is closed
    await expire(t, 32);
    await sync(A);
    assert.ok(!handoffWanted(A.db));
  });

  test("a rotation while waiting doesn't strand the new browser", async () => {
    const { t, A, join } = await twoBrowsers("rotated", "203.0.113.26");
    await expire(t);
    const B = await join("rotated B");
    assert.equal((await sync(A)).handoffs, 1);
    await acct.rotate(A.ctx); // the handoff is sealed under the old key now
    await sync(B); // can't use it, and asks again
    await sync(A);
    await sync(B);
    assert.ok(names(B).includes("Old savings"));
    assert.ok(!getV2Status(B.db).awaitingHistory);
  });

  test("the wait ends when the other browser is logged out", async () => {
    const { t, join } = await twoBrowsers("gone", "203.0.113.24");
    await expire(t);
    const B = await join("gone B");
    await sync(B);
    const others = (await acct.listDevices(B.ctx)).filter((d) => !d.thisDevice);
    await acct.removeDevices(B.ctx, others.map((d) => d.id));
    assert.ok(!getV2Status(B.db).awaitingHistory);
    assert.ok(!handoffWanted(B.db));
    await sync(B);
  });

  test("a browser that lost its keys takes its old entry's place, and doesn't wait for itself", async () => {
    const { t, A, rejoin } = await twoBrowsers("lost-keys", "203.0.113.28");
    await expire(t);
    const oldId = await loseKeys(A);
    await rejoin(A, oldId);
    await sync(A);
    assert.ok(!getV2Status(A.db).awaitingHistory);
    assert.deepEqual(
      (await acct.listDevices(A.ctx)).map((d) => d.thisDevice),
      [true],
    );
    assert.deepEqual(names(A), ["Old savings"]);
  });

  test("the same with another browser kept: only the old entry goes, and the keys are renewed", async () => {
    const { t, A, join, rejoin } = await twoBrowsers("lost-keys-kept", "203.0.113.29");
    const B = await join("lost-keys-kept B");
    await sync(B);
    await expire(t);
    const oldId = await loseKeys(A);
    const version = getTrust(B.db)!.keyVersion;
    await rejoin(A, oldId);
    assert.equal(getTrust(A.db)!.keyVersion, version + 1);
    const ids = (await acct.listDevices(A.ctx)).map((d) => d.id);
    assert.equal(ids.length, 2);
    assert.ok(!ids.includes(oldId) && ids.includes(getV2Status(B.db).account!.deviceId));
    for (const d of [A, B, A, B, A]) await sync(d);
    assert.ok(!getV2Status(A.db).awaitingHistory);
    assert.deepEqual(names(A), names(B));
  });

  test("two waiting browsers answer each other once nobody else is left", async () => {
    const { t, A, join } = await twoBrowsers("both-wait", "203.0.113.35");
    await expire(t);
    const B = await join("both-wait B");
    createAccount(B.db, { name: "Only on B", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(B);
    await expire(t, 31); // C never sees B's batch
    const C = await join("both-wait C");
    createAccount(C.db, { name: "Only on C", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(C);
    // While A is still linked, neither passes its part of the history off as all of it.
    assert.equal((await sync(B)).handoffs, 0);
    assert.equal((await sync(C)).handoffs, 0);
    const a = getV2Status(A.db).account!.deviceId;
    await acct.removeDevices(B.ctx, [a]);
    for (const d of [B, C, B, C, B, C]) await sync(d);
    for (const d of [B, C]) {
      assert.ok(!getV2Status(d.db).awaitingHistory, d.name);
      assert.ok(!handoffWanted(d.db), d.name);
      assert.deepEqual(names(d), ["Only on B", "Only on C"], d.name);
    }
  });

  test("a first-run placeholder profile never replaces the account's own", async () => {
    for (let i = 0; i < 4; i++) {
      const { t, A, join } = await twoBrowsers(`profile-${i}`, `203.0.113.${30 + i}`);
      updateProfile(A.db, { name: "Ama", baseCurrency: "GHS" });
      await sync(A);
      await expire(t);
      const B = await join(`profile-${i} B`);
      // As a fresh browser: nothing on it until SyncOnboarding makes one.
      B.db.delete(profileTable).run();
      B.db.delete(categoriesTable).run();
      await sync(B);
      setupPlaceholderProfile(B.db, { name: "", baseCurrency: "USD" });
      assert.equal(B.db.select().from(categoriesTable).all().length, 0, "no default categories to spread");
      for (const d of [B, A, B, A, B]) await sync(d);
      for (const d of [A, B]) {
        assert.equal(getProfile(d.db)?.name, "Ama", d.name);
        assert.equal(getProfile(d.db)?.baseCurrency, "GHS", d.name);
      }
    }
  });
});

// No device opened Pernce for over 35 days, so the signed device list
// expired (#81). Only renewing the keys may start from it (4.5).
describe("renewing keys whose device list has expired", async () => {
  /** A phone's account with, optionally, other devices linked to it. */
  async function account(tag: string, ip: string, others: ("ios" | "web")[] = []) {
    const t = await testApp();
    const email = `${tag}@example.com`;
    const A = await device(t, `${tag} A`, "ios", ip);
    createAccount(A.db, { name: "Savings", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await acct.startCreateAccount(A.ctx, email);
    await acct.finishCreateAccount(A.ctx, email, t.lastCode(email));
    await sync(A);
    const linked: Device[] = [];
    for (const [i, platform] of others.entries()) {
      const d = await device(t, `${tag} ${i}`, platform, ip);
      const { qr, pending } = await acct.startLink(d.ctx);
      await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
      await acct.confirmJoin(d.ctx, (await acct.pollLink(d.ctx, pending))!);
      linked.push(d);
    }
    for (const d of [A, ...linked, A, ...linked]) await sync(d, false);
    return { t, A, linked };
  }
  const away = async (t: TestApp, days = 40) => {
    t.clock.now += days * DAY;
    await pruneSync(t.ctx);
  };
  /** What "Renew now" does (SyncScreen.tsx). */
  const renewNow = async (d: Device) => {
    await acct.rotate(d.ctx);
    setV2State(d.db, "on");
  };
  const prompts = (d: Device) => (d.admin as ReturnType<typeof phoneAdmin>).prompts;

  test("a phone renews them, and it and the others sync again", async () => {
    const { t, A, linked } = await account("renew-phone", "203.0.113.41", ["ios"]);
    const [B] = linked;
    const version = getTrust(A.db)!.keyVersion;
    await away(t);
    await assert.rejects(acct.listDevices(A.ctx), KeysExpired);
    assert.equal(getV2State(A.db), "keys_expired");

    await renewNow(A);
    assert.equal(getTrust(A.db)!.keyVersion, version + 1);
    createAccount(A.db, { name: "After renewing", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await sync(A);
    await sync(B);
    assert.deepEqual(names(B), ["After renewing", "Savings"]);
    assert.equal((await acct.listDevices(B.ctx)).length, 2);
  });

  test("a web device renews them by itself when it's opened", async () => {
    const { t, linked } = await account("renew-web", "203.0.113.42", ["web"]);
    const [W] = linked;
    const version = getTrust(W.db)!.keyVersion;
    await away(t);
    // Already paused, as a device that ran into it before the fix is.
    await assert.rejects(acct.listDevices(W.ctx), KeysExpired);
    await sync(W);
    assert.equal(getV2State(W.db), "on");
    assert.equal(getTrust(W.db)!.keyVersion, version + 1);
    assert.equal((await acct.listDevices(W.ctx)).length, 2);
  });

  test("a device that missed a renewal, itself expired by now, renews with the newer key", async () => {
    const { t, A, linked } = await account("renew-twice", "203.0.113.43", ["ios"]);
    const [B] = linked;
    await away(t);
    await renewNow(A);
    const version = getTrust(A.db)!.keyVersion;
    await away(t);
    const r = await runSyncV2(B.ctx, { foreground: true });
    assert.equal(r.ok, false);
    assert.equal(getV2State(B.db), "keys_expired");

    const before = prompts(B);
    await renewNow(B);
    assert.equal(prompts(B), before + 1, "one unlock");
    assert.equal(getTrust(B.db)!.keyVersion, version + 1, "really renewed, not just caught up");
    assert.equal((await acct.listDevices(B.ctx)).length, 2);
  });

  test("a device that another one already renewed for takes the new keys, without an unlock", async () => {
    const { t, A, linked } = await account("renewed-already", "203.0.113.44", ["ios"]);
    const [B] = linked;
    await away(t);
    await assert.rejects(acct.listDevices(B.ctx), KeysExpired);
    await renewNow(A);
    const before = prompts(B);
    await renewNow(B);
    assert.equal(prompts(B), before);
    assert.equal(getTrust(B.db)!.keyVersion, getTrust(A.db)!.keyVersion);
    await sync(B);
  });

  test("an expired list is refused everywhere else", async () => {
    const { t, A, linked } = await account("still-refused", "203.0.113.45", ["ios"]);
    const [B] = linked;
    const bId = getV2Status(B.db).account!.deviceId;
    const version = getTrust(A.db)!.keyVersion;
    await away(t);
    const N = await device(t, "still-refused new", "ios", "203.0.113.45");
    const { qr } = await acct.startLink(N.ctx);
    const req = await acct.readScannedRequest(A.ctx, qr);
    await assert.rejects(acct.approveLink(A.ctx, req), KeysExpired);
    await assert.rejects(acct.removeDevices(A.ctx, [bId]), KeysExpired);
    await assert.rejects(acct.newRecoveryKey(A.ctx), KeysExpired);
    await assert.rejects(acct.listDevices(A.ctx), KeysExpired);
    assert.equal(getV2State(A.db), "keys_expired");
    assert.equal(getTrust(A.db)!.keyVersion, version);
  });

  test("renewing still refuses an older list and one with a bad signature", async () => {
    const { t, A } = await account("renew-checks", "203.0.113.46");
    const [older] = await t.db.select().from(syncAccounts);
    const N = await device(t, "renew-checks new", "ios", "203.0.113.46");
    const { qr, pending } = await acct.startLink(N.ctx);
    await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
    await acct.confirmJoin(N.ctx, (await acct.pollLink(N.ctx, pending))!);
    const [current] = await t.db.select().from(syncAccounts);
    await away(t);
    const version = getTrust(A.db)!.keyVersion;

    await t.db.update(syncAccounts).set({ deviceList: older.deviceList, deviceListSig: older.deviceListSig, listVersion: older.listVersion });
    await assert.rejects(acct.rotate(A.ctx), KeysUntrusted);
    assert.match(JSON.stringify(getV2Status(A.db).untrusted), /rollback/);

    await t.db.update(syncAccounts).set({ deviceList: current.deviceList, deviceListSig: older.deviceListSig, listVersion: current.listVersion });
    await assert.rejects(acct.rotate(A.ctx), KeysUntrusted);
    assert.match(JSON.stringify(getV2Status(A.db).untrusted), /device list signature/);
    assert.equal(getTrust(A.db)!.keyVersion, version);
  });
});
