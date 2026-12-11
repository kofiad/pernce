/**
 * The real sync v2 client (mobile/src/sync/v2) against the real server (this
 * package's Hono app on in-memory libSQL), each device with its own
 * in-memory copy of the app's SQLite database (mobile's test-utils, on
 * node:sqlite). Covers the plan's phase 4 flows end to end: account, both
 * link modes with the join confirmation and Cancel, handoffs, removal and
 * rotation followed in the background, recovery, start over, tampering by
 * the server, and the monthly rotation. Needs mobile's dependencies
 * installed; run with `pnpm run test:client` (CI: the verify job).
 */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createTestDb } from "../../mobile/src/data/test-utils";
import { setupProfile } from "../../mobile/src/data/profile";
import { createAccount, listAccounts, updateAccount } from "../../mobile/src/data/accounts";
import type { DB } from "../../mobile/src/data/db";
import { boxKeyFromSecret, newBoxKey, openFrom, setRandomSource, type BoxKey } from "../../mobile/src/sync/keys";
import { SyncV2Api } from "../../mobile/src/sync/v2/api";
import type { AdminKey, DeviceSecrets, V2Context } from "../../mobile/src/sync/v2/context";
import * as acct from "../../mobile/src/sync/v2/account";
import { runSyncV2 } from "../../mobile/src/sync/v2/engine";
import { getTrust, getV2State, getV2Status } from "../../mobile/src/sync/v2/store";
import { syncAccounts, syncBatches, syncDevices } from "../src/db/schema";
import { testApp, type TestApp } from "../test/helpers";

setRandomSource((n) => webcrypto.getRandomValues(new Uint8Array(n)));
const DAY = 24 * 3_600_000;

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

function webAdmin(getDevice: () => DeviceSecrets | null): AdminKey {
  return {
    silent: true,
    async create(boxPub) {
      return boxPub;
    },
    async open(sealed, aad) {
      const d = getDevice();
      return d ? openFrom(boxKeyFromSecret(d.boxSecret), sealed, aad) : null;
    },
    async clear() {},
  };
}

type Device = { name: string; ctx: V2Context; db: DB; admin: AdminKey };

async function device(t: TestApp, name: string, platform: "ios" | "android" | "web"): Promise<Device> {
  const db = await createTestDb();
  setupProfile(db, { name, baseCurrency: "USD" });
  let secrets: DeviceSecrets | null = null;
  const admin = platform === "web" ? webAdmin(() => secrets) : phoneAdmin();
  const api: SyncV2Api = new SyncV2Api({
    baseUrl: () => "https://sync.test",
    signer: async () => {
      if (!secrets) return null;
      const s = secrets;
      const { signEd25519 } = await import("../../mobile/src/sync/keys");
      return { deviceId: s.deviceId, sign: (m) => signEd25519(s.signSeed, m) };
    },
    fetch: ((url: string, init?: RequestInit) => t.app.request(url, init, { SESSION_SECRET: "test-session-secret" })) as typeof fetch,
    now: () => t.clock.now,
  });
  const ctx: V2Context = {
    db,
    api,
    platform,
    deviceName: name,
    now: () => t.clock.now,
    secrets: {
      getDevice: async () => secrets,
      setDevice: async (s) => {
        secrets = s;
      },
      admin,
    },
  };
  return { name, ctx, db, admin };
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
  });

  test("start over: the old devices get account_reset; the new one syncs its local data", async () => {
    const S = await device(t, "Fresh phone", "ios");
    createAccount(S.db, { name: "Kept locally", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
    await acct.requestStartOver(S.ctx, email);
    // S knows nothing about the account: the server names the key version.
    const { recoveryKey: fresh } = await acct.finishStartOver(S.ctx, email, lastStartOverCode(t, email));
    assert.ok(fresh);
    await sync(S);
    assert.ok(names(S).includes("Kept locally"));
    const r = await runSyncV2(B.ctx, { foreground: true });
    assert.equal(r.ok, false);
  });
});

function lastStartOverCode(t: TestApp, email: string): string {
  const mail = t.outbox.filter((m) => m.to === email && /start-over code/.test(m.message.subject)).at(-1);
  return /\b(\d{6})\b/.exec(mail?.message.text ?? "")?.[1] ?? "";
}
