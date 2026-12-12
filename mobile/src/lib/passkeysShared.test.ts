// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { addBackupPasskey, isPasskeyCancelled, passkeyFailure, passkeyRpId, PasskeyFailure, unlockBackupPasskey, type PasskeyDriver } from "./passkeysShared";

let n = 0;
const random = (len: number) => Uint8Array.from({ length: len }, () => n++ & 0xff);
const id = new Uint8Array([9, 9, 9]);
const prf32 = new Uint8Array(32).fill(7);

function fake(o: { createPrf?: Uint8Array | null; enabled?: boolean | null; getPrf?: Uint8Array | null; fail?: unknown }) {
  const calls: string[] = [];
  const driver: PasskeyDriver = {
    async create() {
      calls.push("create");
      if (o.fail) throw passkeyFailure(o.fail);
      return { credentialId: id, prf: o.createPrf ?? null, prfEnabled: o.enabled ?? null };
    },
    async get({ credentialId }) {
      calls.push("get");
      assert.deepEqual(credentialId, id);
      return { credentialId: id, prf: o.getPrf ?? null };
    },
  };
  return { driver, calls };
}

test("adding a passkey uses PRF from creation when the platform gives it (iOS 18)", async () => {
  const { driver, calls } = fake({ createPrf: prf32, enabled: true });
  const added = await addBackupPasskey(driver, "pernce.com", random);
  assert.deepEqual(calls, ["create"]);
  assert.deepEqual(added.prf, prf32);
  assert.equal(added.prfSalt.length, 32);
});

test("adding a passkey unlocks it once when creation only says PRF is enabled (Android, browsers)", async () => {
  const { driver, calls } = fake({ enabled: true, getPrf: prf32 });
  const added = await addBackupPasskey(driver, "pernce.com", random);
  assert.deepEqual(calls, ["create", "get"]);
  assert.deepEqual(added.credentialId, id);
});

test("a passkey without PRF is refused as no_prf", async () => {
  await assert.rejects(addBackupPasskey(fake({ enabled: false }).driver, "pernce.com", random), (e) => e instanceof PasskeyFailure && e.kind === "no_prf");
  await assert.rejects(addBackupPasskey(fake({ enabled: null, getPrf: null }).driver, "pernce.com", random), (e) => e instanceof PasskeyFailure && e.kind === "no_prf");
  await assert.rejects(unlockBackupPasskey(fake({ getPrf: new Uint8Array(16) }).driver, "pernce.com", random, id, prf32), /can’t protect backups/);
});

test("closing the system sheet is cancelled; anything else failed", async () => {
  await assert.rejects(addBackupPasskey(fake({ fail: { name: "NotAllowedError", message: "The operation either timed out or was not allowed." } }).driver, "pernce.com", random), (e) => isPasskeyCancelled(e));
  await assert.rejects(addBackupPasskey(fake({ fail: { code: "ERR_CANCELED", message: "User cancelled" } }).driver, "pernce.com", random), (e) => isPasskeyCancelled(e));
  const other = passkeyFailure(new Error("The RP ID is invalid"));
  assert.equal(other.kind, "failed");
  assert.equal(other.message, "The RP ID is invalid");
  // iOS's canceled code counts; the same digits inside a message don't.
  assert.equal(passkeyFailure({ code: 1001 }).kind, "cancelled");
  assert.equal(passkeyFailure(new Error("Request 10012 failed")).kind, "failed");
});

test("the relying party is pernce.com unless configured, and the page's host on localhost", () => {
  assert.equal(passkeyRpId(undefined), "pernce.com");
  assert.equal(passkeyRpId(undefined, "pernce.vercel.app"), "pernce.com");
  assert.equal(passkeyRpId("money.example"), "money.example");
  assert.equal(passkeyRpId("money.example", "localhost"), "localhost");
});
