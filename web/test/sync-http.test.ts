// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { toBase64 } from "@pernce/core/bytes";
import { authBody, b64, envelope, linkRequestOf, newDevice, newLinkId, newSigner, signedList } from "../scripts/sync-client";
import { SYNC_AUDIENCE, testApp } from "./helpers";

/** The sync v2 routes over HTTP: paths, methods, status codes, bodies and
 * auth. The service logic (every list rule, rotation, recovery, the relay
 * window) is covered on both databases by scripts/sync-checks.ts. */
describe("sync v2 API over HTTP", async () => {
  const t = await testApp();
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const email = "alice@example.com";
  const account = newSigner();
  const A = newDevice("iPhone", "ios", t.clock.now);
  let access = "";

  test("signup: 202 {ok}, and a code is emailed", async () => {
    const res = await t.json("POST", "/api/sync/signup", { email }, { "x-real-ip": "10.1.1.1" });
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(t.lastCode(email).length, 6);
  });

  test("verify: creates the account with its first device", async () => {
    const res = await t.json("POST", "/api/sync/verify", {
      email,
      code: t.lastCode(email),
      accountPublicKey: toBase64(account.pub),
      ...signedList(account, { listVersion: 1, keyVersion: 1, issuedAt: t.clock.now, devices: [A.entry] }),
      wrappedRecovery: b64(300),
      envelope: envelope(),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(typeof body.accountId, "string");
    assert.equal(body.cursor, 0);
  });

  test("token: a signed timestamp gets an access token and the account's state", async () => {
    const res = await t.json("POST", "/api/sync/token", authBody(A, SYNC_AUDIENCE, t.clock.now));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.accessToken && body.accessTokenExpiresAt > t.clock.now);
    assert.deepEqual(
      { keyVersion: body.keyVersion, listVersion: body.listVersion, needsRotation: body.needsRotation, handoffRequests: body.handoffRequests },
      { keyVersion: 1, listVersion: 1, needsRotation: false, handoffRequests: [] },
    );
    access = body.accessToken;
  });

  test("batches: POST returns the seq, GET pages with a cursor", async () => {
    for (const n of [1, 2]) {
      const res = await t.json("POST", "/api/sync/batches", { keyVersion: 1, ciphertext: b64(100) }, bearer(access));
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { seq: n });
    }
    const page = await (await t.request("/api/sync/batches?since=0&limit=1", { headers: bearer(access) })).json();
    assert.equal(page.batches.length, 1);
    assert.equal(page.hasMore, true);
    assert.equal(page.cursor, 1);
    const rest = await (await t.request(`/api/sync/batches?since=${page.cursor}`, { headers: bearer(access) })).json();
    assert.deepEqual(rest.batches.map((b: { seq: number }) => b.seq), [2]);
    assert.equal(rest.hasMore, false);
  });

  test("keys and devices: GET for a linked device", async () => {
    const keys = await (await t.request("/api/sync/keys?from=0", { headers: bearer(access) })).json();
    assert.equal(keys.keyVersion, 1);
    assert.equal(keys.accountPublicKey, toBase64(account.pub));
    assert.ok(keys.envelope.data && keys.envelope.seed);
    const devices = await (await t.request("/api/sync/devices", { headers: bearer(access) })).json();
    assert.deepEqual(devices.devices.map((d: { id: string }) => d.id), [A.id]);
  });

  test("link: request, read, approve and poll, with the right statuses", async () => {
    const B = newDevice("Chrome on Mac", "web", t.clock.now);
    const linkId = newLinkId();
    const created = await t.json("POST", "/api/sync/link", { linkId, req: linkRequestOf(B), mac: b64(32) }, { "x-real-ip": "10.1.1.2" });
    assert.equal(created.status, 200);
    const { pollToken } = await created.json();
    const status = await (await t.request(`/api/sync/link/${linkId}`, { headers: bearer(access) })).json();
    assert.equal(status.status, "requested");
    const approve = await t.json(
      "POST",
      `/api/sync/link/${linkId}/approve`,
      { ...signedList(account, { listVersion: 2, keyVersion: 1, issuedAt: t.clock.now, devices: [A.entry, B.entry] }), envelope: envelope(), tag: b64(32) },
      bearer(access),
    );
    assert.equal(approve.status, 200);
    const poll = await (await t.json("POST", `/api/sync/link/${linkId}/poll`, { pollToken })).json();
    assert.equal(poll.status, "approved");
    assert.equal(poll.accountEmail, email);
    assert.equal((await t.json("GET", `/api/sync/link/not-a-link-id`, undefined, bearer(access))).status, 400);
  });

  test("errors: 401 without a token, 400 for bad bodies, 404 for unknown handoffs, 405 for wrong methods", async () => {
    assert.equal((await t.request("/api/sync/batches")).status, 401);
    assert.equal((await t.request("/api/sync/keys", { headers: bearer("garbage") })).status, 401);
    const bad = await t.json("POST", "/api/sync/batches", { keyVersion: 1, ciphertext: "not base64!" }, bearer(access));
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, "bad_request");
    assert.equal((await t.request("/api/sync/batches", { method: "POST", headers: bearer(access), body: "{" })).status, 400);
    assert.equal((await t.json("DELETE", `/api/sync/handoffs/${randomUUID()}`, undefined, bearer(access))).status, 404);
    const wrong = await t.request("/api/sync/token", { method: "GET" });
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.get("allow"), "POST, OPTIONS");
    for (const gone of ["/api/sync/login", "/api/sync/push", "/api/sync/pull", "/api/sync/refresh", "/api/sync/prelogin"]) {
      assert.equal((await t.json("POST", gone, {})).status, 404, gone);
    }
  });

  test("account: DELETE with a fresh device signature removes everything; the device is then device_removed", async () => {
    const { deleteBody } = await import("../scripts/sync-client");
    const res = await t.json("DELETE", "/api/sync/account", deleteBody(A, SYNC_AUDIENCE, t.clock.now), bearer(access));
    assert.equal(res.status, 200);
    const after = await t.request("/api/sync/keys", { headers: bearer(access) });
    assert.equal(after.status, 403);
    assert.equal((await after.json()).error, "device_removed");
  });
});

describe("email codes: a guess budget per window, not per code", async () => {
  const t = await testApp();
  const email = "budget@example.com";
  const account = newSigner();
  const A = newDevice("iPhone", "ios", t.clock.now);
  let ip = 0;
  const signup = () => t.json("POST", "/api/sync/signup", { email }, { "x-real-ip": `10.9.9.${++ip}` });
  const verify = (code: string) =>
    t.json("POST", "/api/sync/verify", {
      email,
      code,
      accountPublicKey: toBase64(account.pub),
      ...signedList(account, { listVersion: 1, keyVersion: 1, issuedAt: t.clock.now, devices: [A.entry] }),
      wrappedRecovery: b64(300),
      envelope: envelope(),
    });
  const wrong = () => (t.lastCode(email) === "000000" ? "111111" : "000000");
  const status = async (code: string) => (await (await verify(code)).json()).error ?? "ok";

  test("a new code doesn't reset the count; a new window does", async () => {
    await signup();
    for (let i = 0; i < 5; i++) assert.equal(await status(wrong()), "invalid_code");
    t.clock.now += 61_000;
    await signup();
    for (let i = 0; i < 5; i++) assert.equal(await status(wrong()), "invalid_code");
    // Ten guesses spent across two codes: even the right one fails now.
    assert.equal(await status(t.lastCode(email)), "invalid_code");
    t.clock.now += 24 * 3_600_000;
    await signup();
    assert.equal(await status(t.lastCode(email)), "ok");
  });
});
