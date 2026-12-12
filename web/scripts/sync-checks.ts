// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The sync v2 server checks (docs/sync-v2-plan.md, section 5): the whole app
 * over HTTP with a test SyncContext, against whatever database the runner
 * passes in with the real migrations applied: an in-memory libSQL
 * (scripts/verify-sync.ts, `pnpm run db:verify`) or a local Cloudflare D1
 * (scripts/verify-d1.ts, `pnpm run db:verify:d1`), a mailer that keeps the
 * emails, and a clock the checks move. Every list rule is tried with a
 * forbidden change, on both databases. Run each in its own process: the
 * in-memory rate limiters are module state.
 */
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { chainStart, parseDeviceList, startOverFinalizeMessage, type DeviceEntry, type DeviceList } from "@pernce/core/syncKeys";
import { fromBase64, toBase64 } from "@pernce/core/bytes";
import { formatHlc } from "@pernce/core/hlc";
import * as schema from "../src/db/schema";
import type { DbClient } from "../src/db/batch";
import type { SyncContext } from "../src/sync/context";
import type { EmailMessage } from "../src/sync/email";
import {
  authBody,
  b64,
  deleteBody,
  envelope,
  headBody,
  linkRequestOf,
  newDevice,
  newLinkId,
  newSigner,
  signedList,
  signWith,
  transition,
  type Signer,
  type TestDevice,
} from "./sync-client";

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const SESSION_SECRET = "verify-sync-secret";
const AUDIENCE = "https://sync.test";
const T0 = 1_790_000_000_000;
const DAY = 24 * 3_600_000;

/** Runs every check on `db` and returns how many failed. */
export async function runSyncChecks(db: DbClient): Promise<number> {
  const { createApp } = await import("../src/create-app");
  const outbox: { to: string; message: EmailMessage }[] = [];
  let now = T0;
  const pushes: { tokens: string[] }[] = [];
  const ctx: SyncContext = {
    db,
    mail: async (to, message) => {
      outbox.push({ to, message });
    },
    push: async (tokens) => {
      pushes.push({ tokens });
      return { invalidTokens: [] };
    },
    now: () => now,
    config: { maxUsers: 5, quotaBytes: 4_000_000, sessionSecret: SESSION_SECRET, publicOrigin: AUDIENCE, startOverDelayMs: 0 },
  };
  let ipCounter = 0;
  const app = createApp({ createContext: () => ctx });

  type Res = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  async function call(method: string, path: string, body?: unknown, token?: string): Promise<Res> {
    const res = await app.request(
      `/api/sync${path}`,
      {
        method,
        headers: { "content-type": "application/json", "x-real-ip": `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { SESSION_SECRET },
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  }
  const err = (r: Res) => (r.status < 300 ? "ok" : String(r.body.error));
  const lastCode = (to: string) => /\b(\d{6})\b/.exec(outbox.filter((m) => m.to === to).at(-1)?.message.text ?? "")?.[1] ?? "";
  const list = (listVersion: number, keyVersion: number, devices: DeviceEntry[]): DeviceList => ({ listVersion, keyVersion, issuedAt: now, devices });
  const hlc = (wall: number) => formatHlc({ wall, counter: 0, node: "n" });
  async function tokenFor(d: TestDevice): Promise<string> {
    const r = await call("POST", "/token", authBody(d, AUDIENCE, now));
    if (r.status !== 200) throw new Error(`token for ${d.entry.name}: ${JSON.stringify(r.body)}`);
    return r.body.accessToken;
  }

  // ---------------------------------------------------------------------
  console.log("\nTest 1: creating an account: email code, then the first device's signed list");
  const email = "alice@example.com";
  let account: Signer = newSigner();
  const A = newDevice("iPhone", "ios", now);
  check("Sign-up answers 202", (await call("POST", "/signup", { email })).status === 202);
  const code = lastCode(email);
  check("A code was emailed", code.length === 6);
  const verifyBody = (dev: TestDevice, acct: Signer, c: string, l = list(1, 1, [dev.entry])) => ({
    email,
    code: c,
    accountPublicKey: toBase64(acct.pub),
    ...signedList(acct, l),
    wrappedRecovery: b64(300),
    envelope: envelope(),
  });
  check("A wrong code is invalid_code", err(await call("POST", "/verify", verifyBody(A, account, code === "000000" ? "111111" : "000000"))) === "invalid_code");
  check("A first list at version 2 is refused", err(await call("POST", "/verify", verifyBody(A, account, code, list(2, 1, [A.entry])))) === "invalid_list");
  const forged = { ...verifyBody(A, account, code), accountPublicKey: toBase64(newSigner().pub) };
  check("A list not signed by the account key is refused", err(await call("POST", "/verify", forged)) === "invalid_signature");
  const smallOrder = { ...verifyBody(A, account, code), accountPublicKey: toBase64(new Uint8Array(32)) };
  check("A small-order account key is refused", err(await call("POST", "/verify", smallOrder)) === "bad_request");
  const created = await call("POST", "/verify", verifyBody(A, account, code));
  check("The right code creates the account", created.status === 200 && typeof created.body.accountId === "string" && created.body.cursor === 0, JSON.stringify(created.body));
  const accountId: string = created.body.accountId;
  await call("POST", "/signup", { email });
  check("Signing up again sends the 'already have an account' email, no code", /already has one/.test(outbox.at(-1)?.message.text ?? ""));
  check("Verify never replaces an existing account", err(await call("POST", "/verify", verifyBody(newDevice("x"), newSigner(), "123456"))) === "invalid_code");

  // ---------------------------------------------------------------------
  console.log("\nTest 2: device auth: signature, ±2 minutes, no replays");
  const tokA = await call("POST", "/token", authBody(A, AUDIENCE, now));
  check("A signed timestamp gets a token and the account state", tokA.status === 200 && tokA.body.keyVersion === 1 && tokA.body.listVersion === 1 && tokA.body.needsRotation === false);
  let accessA: string = tokA.body.accessToken;
  const once = authBody(A, AUDIENCE, now);
  await call("POST", "/token", once);
  check("The same signed timestamp again is auth_replay", err(await call("POST", "/token", once)) === "auth_replay");
  const skewed = await call("POST", "/token", authBody(A, AUDIENCE, now + 3 * 60_000));
  check("A clock 3 minutes off is clock_skew, with the server's time", err(skewed) === "clock_skew" && skewed.body.serverTime === now);
  A.lastTs = now;
  const otherAudience = { ...authBody(A, "https://evil.example", now) };
  check("A signature for another server is refused", err(await call("POST", "/token", otherAudience)) === "invalid_signature");
  check("An unknown device is device_removed", err(await call("POST", "/token", authBody(newDevice("ghost"), AUDIENCE, now))) === "device_removed");
  check("Without a token, the keys are 401", (await call("GET", "/keys")).status === 401);

  // ---------------------------------------------------------------------
  console.log("\nTest 3: batches: seq order, the current key only, pulls write nothing");
  check("A batch under another key version is key_changed", err(await call("POST", "/batches", { keyVersion: 2, ciphertext: b64(200) }, accessA)) === "key_changed");
  const p1 = await call("POST", "/batches", { keyVersion: 1, ciphertext: b64(200) }, accessA);
  const p2 = await call("POST", "/batches", { keyVersion: 1, ciphertext: b64(300) }, accessA);
  check("Batches get seq 1 and 2", p1.body.seq === 1 && p2.body.seq === 2);
  const pulled = await call("GET", "/batches?since=0", undefined, accessA);
  check("A pull returns both, in order, with the sender", pulled.body.batches.length === 2 && pulled.body.batches[1].seq === 2 && pulled.body.batches[0].deviceId === A.id && pulled.body.cursor === 2 && pulled.body.seq === 2);
  check("A pull from the cursor returns nothing new", (await call("GET", "/batches?since=2", undefined, accessA)).body.batches.length === 0);
  check("A batch over 64 KiB is refused", (await call("POST", "/batches", { keyVersion: 1, ciphertext: b64(64 * 1024 + 3) }, accessA)).status === 400);
  const [acc1] = await db.select().from(schema.syncAccounts).where(eq(schema.syncAccounts.id, accountId));
  check("Storage counts the kept batches", acc1.storageBytes === 500);

  // ---------------------------------------------------------------------
  console.log("\nTest 4: linking, mode 1 (the new device shows the code)");
  const B = newDevice("Chrome on Mac", "web", now);
  const linkB = newLinkId();
  const reqB = await call("POST", "/link", { linkId: linkB, req: linkRequestOf(B), mac: b64(32) });
  check("The new device's request gets a poll token", reqB.status === 200 && typeof reqB.body.pollToken === "string");
  check("The same link id again is link_taken", err(await call("POST", "/link", { linkId: linkB, req: linkRequestOf(B), mac: b64(32) })) === "link_taken");
  const status = await call("GET", `/link/${linkB}`, undefined, accessA);
  check("The approver reads the request", status.body.status === "requested" && status.body.req.deviceId === B.id);
  check("Polling before approval says pending", (await call("POST", `/link/${linkB}/poll`, { pollToken: reqB.body.pollToken })).body.status === "pending");
  check("Polling with a wrong token is not_found", err(await call("POST", `/link/${linkB}/poll`, { pollToken: "nope" })) === "not_found");
  const impostor = newDevice("Chrome on Mac", "web", now);
  const swapped = { ...impostor.entry, id: B.id };
  check(
    "Approving a list whose added entry differs from the request is refused",
    err(await call("POST", `/link/${linkB}/approve`, { ...signedList(account, list(2, 1, [A.entry, swapped])), envelope: envelope(), tag: b64(32) }, accessA)) === "invalid_list",
  );
  check(
    "Approving with a list signed by another key is refused",
    err(await call("POST", `/link/${linkB}/approve`, { ...signedList(newSigner(), list(2, 1, [A.entry, B.entry])), envelope: envelope(), tag: b64(32) }, accessA)) === "invalid_signature",
  );
  check(
    "Approving at a stale list version is devices_changed",
    err(await call("POST", `/link/${linkB}/approve`, { ...signedList(account, list(3, 1, [A.entry, B.entry])), envelope: envelope(), tag: b64(32) }, accessA)) === "devices_changed",
  );
  const approve = await call("POST", `/link/${linkB}/approve`, { ...signedList(account, list(2, 1, [A.entry, B.entry])), envelope: envelope(), tag: b64(32) }, accessA);
  check("The right approval goes through", approve.status === 200 && approve.body.listVersion === 2, JSON.stringify(approve.body));
  check("A second approval is link_taken", err(await call("POST", `/link/${linkB}/approve`, { ...signedList(account, list(3, 1, [A.entry, B.entry])), envelope: envelope(), tag: b64(32) }, accessA)) === "link_taken");
  const poll = await call("POST", `/link/${linkB}/poll`, { pollToken: reqB.body.pollToken });
  check("The new device gets the approval and the account's email from the server", poll.body.status === "approved" && poll.body.accountEmail === email && poll.body.keyVersion === 1);
  check("The owner was emailed about the new device", /Chrome on Mac/.test(outbox.at(-1)?.message.text ?? ""));
  const accessB = await tokenFor(B);
  const stateA = await call("GET", "/batches?since=2", undefined, accessA);
  check("The new device's handoff request shows in the other devices' pulls", JSON.stringify(stateA.body.handoffRequests) === JSON.stringify([B.id]));

  // ---------------------------------------------------------------------
  console.log("\nTest 5: handoffs in database chunks");
  const handoffId = randomUUID();
  const size = 512 * 1024 + 10;
  const createBody = { handoffId, targetDeviceId: B.id, keyVersion: 1, sealedDesc: b64(200), size, chunks: 2 };
  check("A wrong chunk count is refused", (await call("POST", "/handoffs", { ...createBody, chunks: 3 }, accessA)).status === 400);
  check("A source claims the request", (await call("POST", "/handoffs", createBody, accessA)).status === 200);
  check("A second claim while the first is live is handoff_taken", err(await call("POST", "/handoffs", { ...createBody, handoffId: randomUUID() }, accessA)) === "handoff_taken");
  check("A device can't hand off to itself", err(await call("POST", "/handoffs", { ...createBody, handoffId: randomUUID(), targetDeviceId: B.id }, accessB)) === "bad_request");
  check("The request no longer shows while it's claimed", (await call("GET", "/batches?since=2", undefined, accessA)).body.handoffRequests.length === 0);
  check("A chunk of the wrong size is refused", (await call("PUT", `/handoffs/${handoffId}/chunks/1`, { data: b64(11) }, accessA)).status === 400);
  check("Completing with chunks missing is refused", (await call("POST", `/handoffs/${handoffId}/complete`, undefined, accessA)).status === 400);
  await call("PUT", `/handoffs/${handoffId}/chunks/0`, { data: b64(512 * 1024) }, accessA);
  await call("PUT", `/handoffs/${handoffId}/chunks/1`, { data: b64(10) }, accessA);
  check("Completing with every chunk works", (await call("POST", `/handoffs/${handoffId}/complete`, undefined, accessA)).status === 200);
  check("The target sees the completed handoff", (await call("GET", "/handoffs", undefined, accessB)).body.handoffs[0]?.handoffId === handoffId);
  check("Another device can't download it", (await call("GET", `/handoffs/${handoffId}/chunks/0`, undefined, accessA)).status === 404);
  const chunk1 = await call("GET", `/handoffs/${handoffId}/chunks/1`, undefined, accessB);
  check("The target downloads a chunk", Buffer.from(chunk1.body.data, "base64").length === 10);
  check("The target deletes it once imported", (await call("DELETE", `/handoffs/${handoffId}`, undefined, accessB)).status === 200);
  const [acc2] = await db.select().from(schema.syncAccounts).where(eq(schema.syncAccounts.id, accountId));
  check("...which gives its storage back", acc2.storageBytes === 500, String(acc2.storageBytes));
  check("...and the request is answered", (await call("GET", "/batches?since=2", undefined, accessA)).body.handoffRequests.length === 0);

  // ---------------------------------------------------------------------
  console.log("\nTest 6: head reports");
  const head1 = chainStart(1, account.pub);
  check("A device posts its signed head", (await call("POST", "/devices/head", headBody(B, 1, head1), accessB)).status === 200);
  check("A head signed by another device is refused", err(await call("POST", "/devices/head", headBody(A, 1, head1), accessB)) === "invalid_signature");
  check("A head at a seq the account hasn't reached is refused", (await call("POST", "/devices/head", headBody(B, 1, head1, 99), accessB)).status === 400);
  const digestB = new Uint8Array(128).fill(7);
  check("A head with a state digest at a seq is stored", (await call("POST", "/devices/head", headBody(B, 1, head1, 2, digestB), accessB)).status === 200);
  const keys1 = await call("GET", "/keys?from=0", undefined, accessA);
  check("GET /keys returns the head, the list and this device's envelope", keys1.body.heads.length === 1 && keys1.body.heads[0].deviceId === B.id && keys1.body.envelope?.data && keys1.body.transitions.length === 0);
  const lastPage = await call("GET", "/batches?since=0", undefined, accessA);
  check(
    "The last pull page carries every head report with its digest",
    !lastPage.body.hasMore && lastPage.body.heads.length === 1 && lastPage.body.heads[0].appliedSeq === 2 && lastPage.body.heads[0].stateDigest === toBase64(digestB),
    JSON.stringify(lastPage.body.heads),
  );
  const firstPage = await call("GET", "/batches?since=0&limit=1", undefined, accessA);
  check("A page with more to come carries none", firstPage.body.hasMore === true && firstPage.body.heads.length === 0, JSON.stringify(firstPage.body));

  // ---------------------------------------------------------------------
  console.log("\nTest 7: rotation: transition checks, the seq check, envelopes for every device");
  const account2 = newSigner();
  const rotateBody = (over: Record<string, unknown> = {}, opts: { signer?: Signer; devices?: DeviceEntry[]; listVersion?: number; seq?: number } = {}) => {
    const lv = opts.listVersion ?? 3;
    return {
      fromVersion: 1,
      pulledSeq: 2,
      ...transition(opts.signer ?? account, { fromVersion: 1, newPub: account2.pub, listVersion: lv, cutoffHlc: hlc(now), seq: opts.seq ?? 2 }),
      accountPublicKey: toBase64(account2.pub),
      ...signedList(account2, list(lv, 2, opts.devices ?? [A.entry, B.entry])),
      envelopes: [A, B].map((d) => ({ deviceId: d.id, ...envelope() })),
      wrappedRecovery: b64(300),
      newRecoveryKey: false,
      ...over,
    };
  };
  check("A stale pulledSeq is seq_changed", err(await call("POST", "/rotate", rotateBody({ pulledSeq: 1 }), accessA)) === "seq_changed");
  check("A transition signed by a key other than the current one is refused", err(await call("POST", "/rotate", rotateBody({}, { signer: newSigner() }), accessA)) === "invalid_signature");
  check("A rotation that adds a device is refused", err(await call("POST", "/rotate", rotateBody({}, { devices: [A.entry, B.entry, newDevice("x").entry] }), accessA)) === "invalid_list");
  check("A missing envelope is refused", (await call("POST", "/rotate", rotateBody({ envelopes: [{ deviceId: A.id, ...envelope() }] }), accessA)).status === 400);
  check("A transition whose new key isn't accountPublicKey is refused", (await call("POST", "/rotate", rotateBody({ accountPublicKey: toBase64(newSigner().pub) }), accessA)).status >= 400);
  const futureCutoff = { ...rotateBody(), ...transition(account, { fromVersion: 1, newPub: account2.pub, listVersion: 3, cutoffHlc: hlc(now + 2 * 3_600_000), seq: 2 }) };
  check("A cutoff more than the drift bound in the future is refused", (await call("POST", "/rotate", futureCutoff, accessA)).status === 400);
  check("A transition whose seq isn't pulledSeq is refused", (await call("POST", "/rotate", rotateBody({}, { seq: 1 }), accessA)).status === 400);
  const rot = await call("POST", "/rotate", rotateBody({ newRecoveryKey: true }), accessA);
  check("A valid rotation moves to key version 2", rot.status === 200 && rot.body.keyVersion === 2, JSON.stringify(rot.body));
  check("...and the owner hears about the new recovery key", /recovery key was changed/.test(outbox.at(-1)?.message.subject ?? ""));
  check("Pushing under the old key is now key_changed", err(await call("POST", "/batches", { keyVersion: 1, ciphertext: b64(100) }, accessB)) === "key_changed");
  check("A racing rotation from version 1 is key_changed", err(await call("POST", "/rotate", rotateBody(), accessB)) === "key_changed");
  const keys2 = await call("GET", "/keys?from=1", undefined, accessB);
  check("The other device fetches the transition and its new envelope", keys2.body.keyVersion === 2 && keys2.body.transitions.length === 1 && keys2.body.envelope?.data);
  account = account2;
  check("Pushing under the new key works", (await call("POST", "/batches", { keyVersion: 2, ciphertext: b64(100) }, accessB)).body.seq === 3);

  // ---------------------------------------------------------------------
  console.log("\nTest 8: linking, mode 2 (the approving device shows the code)");
  const C = newDevice("Pixel", "android", now);
  const D = newDevice("Pixel", "android", now);
  const offer = newLinkId();
  check("A linked device opens an offer", (await call("POST", "/link/offer", { linkId: offer }, accessB)).status === 200);
  check("Before anyone joins, the offer is open", (await call("GET", `/link/${offer}`, undefined, accessB)).body.status === "open");
  const joinC = await call("POST", `/link/${offer}/join`, { req: linkRequestOf(C), mac: b64(32) });
  check("The new phone joins", joinC.status === 200 && joinC.body.pollToken);
  check("A second join is link_taken", err(await call("POST", `/link/${offer}/join`, { req: linkRequestOf(D), mac: b64(32) })) === "link_taken");
  check("The offering account sees who joined", (await call("GET", `/link/${offer}`, undefined, accessA)).body.req?.deviceId === C.id);
  const approveC = await call("POST", `/link/${offer}/approve`, { ...signedList(account, list(4, 2, [A.entry, B.entry, C.entry])), envelope: envelope(), tag: b64(32) }, accessB);
  check("The offering device approves", approveC.status === 200);
  const accessC = await tokenFor(C);

  // ---------------------------------------------------------------------
  console.log("\nTest 9: removal and leave");
  check("devices/remove can't remove the caller", err(await call("POST", "/devices/remove", signedList(account, list(5, 2, [B.entry, C.entry])), accessA)) === "invalid_list");
  check("devices/remove can't add", err(await call("POST", "/devices/remove", signedList(account, list(5, 2, [A.entry, B.entry, C.entry, D.entry])), accessA)) === "invalid_list");
  check("devices/remove at a stale version is devices_changed", err(await call("POST", "/devices/remove", signedList(account, list(9, 2, [A.entry, C.entry])), accessA)) === "devices_changed");
  const renamed = { ...C.entry, name: "Renamed" };
  check("Renaming a device is refused", err(await call("POST", "/devices/remove", signedList(account, list(5, 2, [A.entry, renamed])), accessA)) === "invalid_list");
  const removeB = await call("POST", "/devices/remove", signedList(account, list(5, 2, [A.entry, C.entry])), accessA);
  check("A removes B", removeB.status === 200);
  check("B's very next request is device_removed", err(await call("POST", "/batches", { keyVersion: 2, ciphertext: b64(100) }, accessB)) === "device_removed");
  check("B can't get a new token either", err(await call("POST", "/token", authBody(B, AUDIENCE, now))) === "device_removed");
  check("The removal set needs_rotation", (await call("POST", "/token", authBody(A, AUDIENCE, now))).body.needsRotation === true);
  check("leave can only remove the caller", err(await call("POST", "/devices/leave", signedList(account, list(6, 2, [C.entry])), accessC)) === "invalid_list");
  check("C leaves", (await call("POST", "/devices/leave", signedList(account, list(6, 2, [A.entry])), accessC)).status === 200);
  check("C is out at once", err(await call("GET", "/keys", undefined, accessC)) === "device_removed");
  accessA = await tokenFor(A);

  // ---------------------------------------------------------------------
  console.log("\nTest 10: at most 8 devices");
  const many = Array.from({ length: 8 }, (_, i) => newDevice(`Phone ${i}`, "ios", now));
  const manyEntries = many.map((d) => d.entry);
  const nine = newLinkId();
  await call("POST", "/link", { linkId: nine, req: linkRequestOf(many[0]), mac: b64(32) });
  check(
    "A list of 9 devices can't even be built",
    (() => {
      try {
        signedList(account, list(7, 2, [A.entry, ...manyEntries]));
        return false;
      } catch {
        return true;
      }
    })(),
  );
  const forgedNine = toBase64(Buffer.concat([fromBase64(signedList(account, list(7, 2, [A.entry, ...manyEntries.slice(0, 7)])).listBytes), Buffer.alloc(1)]));
  check("Hand-made list bytes that don't parse are refused", err(await call("POST", `/link/${nine}/approve`, { listBytes: forgedNine, listSig: b64(64), envelope: envelope(), tag: b64(32) }, accessA)) === "invalid_list");

  // ---------------------------------------------------------------------
  console.log("\nTest 11a: recovery, keeping the other devices");
  await call("POST", "/recover", { email });
  const keepConf = await call("POST", "/recover/confirm", { email, code: lastCode(email) });
  const keepBefore = parseDeviceList(fromBase64(keepConf.body.listBytes));
  const rotationBefore = (await call("GET", "/keys", undefined, accessA)).body.needsRotation;
  const K = newDevice("Old iPad", "ios", now);
  const keep = await call("POST", "/recover/finish", {
    recoverToken: keepConf.body.recoverToken,
    ...signedList(account, list(keepBefore.listVersion + 1, keepBefore.keyVersion, [...keepBefore.devices, K.entry])),
    envelope: envelope(),
  });
  check("Recovering with the others kept adds only this device", keep.status === 200 && keep.body.accountId === accountId, JSON.stringify(keep.body));
  check("The other devices stay in", (await call("GET", "/keys", undefined, accessA)).status === 200);
  const accessK = await tokenFor(K);
  const keptList = parseDeviceList(fromBase64((await call("GET", "/devices", undefined, accessK)).body.listBytes));
  check("The list holds the old devices plus the recovered one", keptList.devices.length === keepBefore.devices.length + 1 && keptList.devices.some((d) => d.id === K.id));
  check("Keeping the others doesn't ask for a rotation of its own", (await call("GET", "/keys", undefined, accessK)).body.needsRotation === rotationBefore);
  check("The owner is told a device joined with the recovery key", /recovery key/.test(outbox.at(-1)?.message.subject ?? ""));

  // ---------------------------------------------------------------------
  console.log("\nTest 11: recovery, logging out every other device");
  check("Recover answers 202 and emails a code", (await call("POST", "/recover", { email })).status === 202 && /recovery code/.test(outbox.at(-1)?.message.subject ?? ""));
  check("An unknown email also gets 202, with no mail", (await call("POST", "/recover", { email: "nobody@example.com" })).status === 202 && outbox.at(-1)?.to === email);
  const conf = await call("POST", "/recover/confirm", { email, code: lastCode(email) });
  check("The code gives the wrapped recovery bundle and a token", conf.status === 200 && conf.body.wrappedRecovery && conf.body.recoverToken && conf.body.keyVersion === 2);
  const current = parseDeviceList(fromBase64(conf.body.listBytes));
  const R = newDevice("New iPhone", "ios", now);
  check(
    "Recovery can't keep some devices and drop others",
    err(await call("POST", "/recover/finish", { recoverToken: conf.body.recoverToken, ...signedList(account, list(current.listVersion + 1, 2, [R.entry, A.entry, newDevice("y").entry])), envelope: envelope() })) === "invalid_list",
  );
  const fin = await call("POST", "/recover/finish", { recoverToken: conf.body.recoverToken, ...signedList(account, list(current.listVersion + 1, 2, [R.entry])), envelope: envelope() });
  check("Finishing with only itself logs everyone else out", fin.status === 200 && fin.body.accountId === accountId && typeof fin.body.cursor === "number", JSON.stringify(fin.body));
  check("The token finishes one recovery only", err(await call("POST", "/recover/finish", { recoverToken: conf.body.recoverToken, ...signedList(account, list(current.listVersion + 2, 2, [R.entry])), envelope: envelope() })) === "unauthorized");
  check("A is out", err(await call("GET", "/keys", undefined, accessA)) === "device_removed");
  const accessR = await tokenFor(R);
  check("The recovered device must rotate next", (await call("GET", "/keys", undefined, accessR)).body.needsRotation === true);

  // ---------------------------------------------------------------------
  console.log("\nTest 12: the 30-day relay window");
  now += 31 * DAY;
  const accessR2 = await tokenFor(R);
  await call("POST", "/batches", { keyVersion: 2, ciphertext: b64(100) }, accessR2);
  const { pruneSyncData } = await import("../src/sync/relay");
  const pruned = await pruneSyncData(ctx);
  check("The prune deletes batches older than 30 days", pruned.batches === 3, JSON.stringify(pruned));
  const expired = await call("GET", "/batches?since=0", undefined, accessR2);
  check("A pull from before the window is 410 cursor_expired", expired.status === 410 && expired.body.error === "cursor_expired" && expired.body.prunedSeq === 3);
  const fresh = await call("GET", "/batches?since=3", undefined, accessR2);
  check("A pull from the oldest kept batch works", fresh.status === 200 && fresh.body.batches.length === 1 && fresh.body.batches[0].seq === 4);
  const [acc3] = await db.select().from(schema.syncAccounts).where(eq(schema.syncAccounts.id, accountId));
  check("Storage drops with the pruned batches", acc3.storageBytes === 100, String(acc3.storageBytes));

  // ---------------------------------------------------------------------
  console.log("\nTest 13: start over");
  await call("POST", "/start-over", { email });
  check("A start-over code is emailed", /start-over code/.test(outbox.at(-1)?.message.subject ?? ""));
  const S = newDevice("Fresh phone", "ios", now);
  const account3 = newSigner();
  const soBody = (keyVersion: number) => ({
    email,
    code: lastCode(email),
    accountPublicKey: toBase64(account3.pub),
    ...signedList(account3, list(1, keyVersion, [S.entry])),
    wrappedRecovery: b64(300),
    envelope: envelope(),
  });
  const wrongVersion = await call("POST", "/start-over/finish", soBody(2));
  check("A start over at the wrong key version is told the next one, once the code checks out", err(wrongVersion) === "invalid_list" && wrongVersion.body.nextKeyVersion === 3);
  check("...but not with a wrong code", (await call("POST", "/start-over/finish", { ...soBody(2), code: lastCode(email) === "000000" ? "111111" : "000000" })).body.nextKeyVersion === undefined);
  const so = await call("POST", "/start-over/finish", soBody(3));
  check("Start over runs at once, with the latest seq as the cursor", so.status === 200 && so.body.cursor === 4, JSON.stringify(so.body));
  check("The old devices get account_reset, not device_removed", err(await call("POST", "/token", authBody(R, AUDIENCE, now))) === "account_reset");
  const accessS = await tokenFor(S);
  const afterReset = await call("GET", `/batches?since=${so.body.cursor}`, undefined, accessS);
  check("The relay is empty and the new device pulls from its cursor", afterReset.status === 200 && afterReset.body.batches.length === 0 && afterReset.body.keyVersion === 3);
  check("The transitions are gone and the chain starts again", (await call("GET", "/keys?from=0", undefined, accessS)).body.transitions.length === 0);

  console.log("\nTest 13a: linking again after a start over");
  const N = newDevice("New laptop", "web", now);
  const relink = newLinkId();
  const relinkReq = await call("POST", "/link", { linkId: relink, req: linkRequestOf(N), mac: b64(32) });
  check("A new device asks to join the reset account", relinkReq.status === 200 && relinkReq.body.pollToken);
  check("The start-over device sees the request", (await call("GET", `/link/${relink}`, undefined, accessS)).body.req?.deviceId === N.id);
  check(
    "It approves under the new account key, at list version 2",
    (await call("POST", `/link/${relink}/approve`, { ...signedList(account3, list(2, 3, [S.entry, N.entry])), envelope: envelope(), tag: b64(32) }, accessS)).status === 200,
  );
  const relinked = await call("POST", `/link/${relink}/poll`, { pollToken: relinkReq.body.pollToken });
  check("The new device is approved into the new key chain", relinked.body.status === "approved" && relinked.body.keyVersion === 3 && relinked.body.accountPublicKey === toBase64(account3.pub));
  const accessN = await tokenFor(N);
  const nSeq = (await call("POST", "/batches", { keyVersion: 3, ciphertext: b64(100) }, accessN)).body.seq;
  const sPull = await call("GET", `/batches?since=${so.body.cursor}`, undefined, accessS);
  check("Its changes reach the start-over device", sPull.body.batches.length === 1 && sPull.body.batches[0].seq === nSeq && sPull.body.batches[0].deviceId === N.id);
  check("A device the start over removed is still account_reset", err(await call("POST", "/token", authBody(R, AUDIENCE, now))) === "account_reset");

  // ---------------------------------------------------------------------
  console.log("\nTest 13b: the start-over delay (D6), in an account of its own");
  ctx.config.startOverDelayMs = 72 * 3_600_000;
  const dora = "dora@example.com";
  const doraAcct = newSigner();
  const P = newDevice("Dora's phone", "ios", now);
  await call("POST", "/signup", { email: dora });
  const doraMade = await call("POST", "/verify", { email: dora, code: lastCode(dora), accountPublicKey: toBase64(doraAcct.pub), ...signedList(doraAcct, list(1, 1, [P.entry])), wrappedRecovery: b64(300), envelope: envelope() });
  check("A second account for the delay checks", doraMade.status === 200);
  let accessP = await tokenFor(P);
  await call("POST", "/push-token", { token: "ExponentPushToken[dora-phone]" }, accessP);
  const startOverBody = (dev: TestDevice, acct: Signer, keyVersion: number) => ({
    email: dora,
    code: lastCode(dora),
    accountPublicKey: toBase64(acct.pub),
    ...signedList(acct, list(1, keyVersion, [dev.entry])),
    wrappedRecovery: b64(300),
    envelope: envelope(),
  });
  const finalizeBody = (acct: Signer, signer = acct) => ({ accountPublicKey: toBase64(acct.pub), ts: now, sig: toBase64(signWith(signer, startOverFinalizeMessage(acct.pub, now))) });

  const F1 = newDevice("Thief's phone", "android", now);
  const f1Acct = newSigner();
  await call("POST", "/start-over", { email: dora });
  const pushesBefore = pushes.length;
  const sched = await call("POST", "/start-over/finish", startOverBody(F1, f1Acct, 2));
  check("With a delay, the start over is scheduled, not run", sched.status === 200 && sched.body.scheduled === true && sched.body.startOverAt === now + 72 * 3_600_000, JSON.stringify(sched.body));
  check("The owner is emailed when it will run", /start over is scheduled/.test(outbox.at(-1)?.message.subject ?? ""));
  check("The linked devices are woken to surface it", pushes.length === pushesBefore + 1 && pushes.at(-1)!.tokens.includes("ExponentPushToken[dora-phone]"));
  const pState = await call("POST", "/token", authBody(P, AUDIENCE, now));
  check("Nothing is erased yet, and the linked device's state names the time", pState.status === 200 && pState.body.startOverAt === sched.body.startOverAt);
  accessP = pState.body.accessToken;
  check("Finalizing early is still scheduled", (await call("POST", "/start-over/finalize", finalizeBody(f1Acct))).body.scheduled === true);
  check("A finalize not signed by the new account key is refused", err(await call("POST", "/start-over/finalize", finalizeBody(f1Acct, newSigner()))) === "invalid_signature");
  check("The linked device cancels it", (await call("POST", "/start-over/cancel", undefined, accessP)).status === 200);
  check("The owner is told it was cancelled", /cancelled/.test(outbox.at(-1)?.message.subject ?? ""));
  check("A second cancel finds nothing", err(await call("POST", "/start-over/cancel", undefined, accessP)) === "not_found");
  now += 73 * 3_600_000;
  check("Once cancelled, the requester's finalize is refused, even after the delay", err(await call("POST", "/start-over/finalize", finalizeBody(f1Acct))) === "start_over_cancelled");
  const pAfterCancel = await call("POST", "/token", authBody(P, AUDIENCE, now));
  check("The linked device is still in, with nothing pending", pAfterCancel.status === 200 && pAfterCancel.body.startOverAt === null);
  accessP = pAfterCancel.body.accessToken;

  const F2 = newDevice("Dora's new phone", "ios", now);
  const f2Acct = newSigner();
  await call("POST", "/start-over", { email: dora });
  const sched2 = await call("POST", "/start-over/finish", startOverBody(F2, f2Acct, 2));
  check("Scheduled again", sched2.body.scheduled === true);
  now += 72 * 3_600_000 + 1;
  const fin2 = await call("POST", "/start-over/finalize", finalizeBody(f2Acct));
  check("After the delay, the requester's finalize runs it", fin2.status === 200 && fin2.body.accountId === doraMade.body.accountId && typeof fin2.body.cursor === "number", JSON.stringify(fin2.body));
  check("The old device gets account_reset", err(await call("POST", "/token", authBody(P, AUDIENCE, now))) === "account_reset");
  const accessF2 = await tokenFor(F2);
  check("The new device is in, at the next key version", (await call("GET", "/keys", undefined, accessF2)).body.keyVersion === 2);
  check("Finalizing again just answers the joined account", (await call("POST", "/start-over/finalize", finalizeBody(f2Acct))).body.accountId === doraMade.body.accountId);

  const F3 = newDevice("Dora's tablet", "ios", now);
  const f3Acct = newSigner();
  await call("POST", "/start-over", { email: dora });
  check("Scheduled a third time", (await call("POST", "/start-over/finish", startOverBody(F3, f3Acct, 3))).body.scheduled === true);
  now += 73 * 3_600_000;
  const cronRun = await pruneSyncData(ctx);
  check("The daily cron runs a start over whose device never came back", cronRun.startOvers === 1, JSON.stringify(cronRun));
  check("F2 is now reset", err(await call("POST", "/token", authBody(F2, AUDIENCE, now))) === "account_reset");
  check("The requester's device can sign in afterwards", (await call("GET", "/keys", undefined, await tokenFor(F3))).body.keyVersion === 3);
  check("Its late finalize answers the joined account", (await call("POST", "/start-over/finalize", finalizeBody(f3Acct))).body.accountId === doraMade.body.accountId);
  check("Nothing is left pending", (await db.select().from(schema.syncPendingStartOver)).length === 0);

  // A linked device rotates during the delay: the scheduled list is for a
  // key version that has moved on, so it's dropped and the owner told.
  const doraId = doraMade.body.accountId as string;
  const bumpKey = async (to: number) => db.update(schema.syncAccounts).set({ keyVersion: to }).where(eq(schema.syncAccounts.id, doraId));
  const F4 = newDevice("Dora's laptop", "ios", now);
  const f4Acct = newSigner();
  await call("POST", "/start-over", { email: dora });
  check("Scheduled a fourth time", (await call("POST", "/start-over/finish", startOverBody(F4, f4Acct, 4))).body.scheduled === true);
  await bumpKey(4);
  now += 73 * 3_600_000;
  check("After a rotation, the requester's finalize hears it was cancelled", err(await call("POST", "/start-over/finalize", finalizeBody(f4Acct))) === "start_over_cancelled");
  check("...and the owner is told why", /couldn.t run/.test(outbox.at(-1)?.message.subject ?? ""));
  check("...and nothing is left pending", (await db.select().from(schema.syncPendingStartOver)).length === 0);
  const F5 = newDevice("Dora's old phone", "ios", now);
  const f5Acct = newSigner();
  await call("POST", "/start-over", { email: dora });
  check("Scheduled a fifth time", (await call("POST", "/start-over/finish", startOverBody(F5, f5Acct, 5))).body.scheduled === true);
  await bumpKey(5);
  now += 73 * 3_600_000;
  const staleRun = await pruneSyncData(ctx);
  check("After a rotation, the cron runs nothing, drops it and tells the owner", staleRun.startOvers === 0 && /couldn.t run/.test(outbox.at(-1)?.message.subject ?? ""), JSON.stringify(staleRun));
  check("Nothing is left pending after the cron either", (await db.select().from(schema.syncPendingStartOver)).length === 0);
  ctx.config.startOverDelayMs = 0;

  // ---------------------------------------------------------------------
  console.log("\nTest 14: deleting the account needs a fresh device signature");
  // The delay checks moved the clock on: a fresh token first.
  const accessS14 = await tokenFor(S);
  check("A replayed signature is refused", err(await call("DELETE", "/account", { ...deleteBody(S, AUDIENCE, now), ts: S.lastTs - 1 }, accessS14)) !== "ok");
  check("A fresh one deletes everything", (await call("DELETE", "/account", deleteBody(S, AUDIENCE, now), accessS14)).status === 200);
  check(
    "The account is gone, and only that one",
    (await db.select().from(schema.syncAccounts).where(eq(schema.syncAccounts.id, accountId))).length === 0 &&
      (await db.select().from(schema.syncDevices).where(eq(schema.syncDevices.accountId, accountId))).length === 0 &&
      (await db.select().from(schema.syncAccounts)).length === 1,
  );

  // ---------------------------------------------------------------------
  console.log("\nTest 15: request validation");
  const { postBatchSchema, signupSchema, tokenSchema } = await import("../src/sync/schemas");
  const parsedEmail = signupSchema.safeParse({ email: "  Alice@Example.COM " });
  check("Emails are trimmed and lower-cased", parsedEmail.success && parsedEmail.data.email === "alice@example.com");
  check("Upper-case device ids are refused", !tokenSchema.safeParse({ deviceId: randomUUID().toUpperCase(), ts: now, sig: b64(64) }).success);
  check("Non-base64 ciphertext is refused", !postBatchSchema.safeParse({ keyVersion: 1, ciphertext: "not base64!" }).success);

  console.log("\nTest 16: the daily rate run tracks core's currencies, prunes retired ones, and is repeatable");
  const { refreshAllRates } = await import("../src/lib/fx");
  const { CURRENCIES } = await import("@pernce/core/currency");
  await db.insert(schema.currencies).values({ code: "BGN", name: "Bulgarian Lev", symbol: "лв" });
  await db.insert(schema.exchangeRates).values({ currency: "BGN", rateToUsd: "0.57", source: "old", updatedAt: new Date() });
  const quotes = { usd: Object.fromEntries(CURRENCIES.map((c) => [c.code.toLowerCase(), 4])) };
  const updated = await refreshAllRates({ db, quotes });
  const trackedAfter = (await db.select().from(schema.currencies)).map((c) => c.code).sort();
  const ratesAfter = await db.select().from(schema.exchangeRates);
  check("Every core currency is tracked and the retired one is gone", JSON.stringify(trackedAfter) === JSON.stringify(CURRENCIES.map((c) => c.code).sort()));
  check("The retired currency's cached rate is gone too", !ratesAfter.some((r) => r.currency === "BGN"));
  check("A rate is stored for every currency but USD, inverted to 1 unit -> USD", updated.length === CURRENCIES.length - 1 && ratesAfter.length === updated.length && ratesAfter.find((r) => r.currency === "ZAR")?.rateToUsd === "0.25");
  await refreshAllRates({ db, quotes: { usd: Object.fromEntries(CURRENCIES.map((c) => [c.code.toLowerCase(), 5])) } });
  check("A second run updates in place", (await db.select().from(schema.exchangeRates)).length === ratesAfter.length && (await db.select().from(schema.exchangeRates).where(eq(schema.exchangeRates.currency, "ZAR")))[0].rateToUsd === "0.2");

  console.log(`\n${passed} passed, ${failed} failed.`);
  return failed;
}
