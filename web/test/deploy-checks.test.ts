// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { parseEnv } from "node:util";
// @ts-expect-error: plain .mjs deploy scripts, no types.
import { checkBuild, deploySettings, pickAccount } from "../scripts/deploy-checks.mjs";
// @ts-expect-error: a plain .mjs build script, no types.
import { wellKnownFiles } from "../scripts/well-known.mjs";

const PRINT = "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";
const GOOD = { GOOGLE_WEB_CLIENT_ID: "123-abc.apps.googleusercontent.com", ANDROID_CERT_SHA256: PRINT };

describe("the settings a pernce.com deploy needs", () => {
  test("pernce.com.env has them all", () => {
    const file = parseEnv(readFileSync(join(import.meta.dirname, "..", "pernce.com.env"), "utf8"));
    assert.deepEqual(Object.keys(deploySettings({}, file)).sort(), ["ANDROID_CERT_SHA256", "GOOGLE_WEB_CLIENT_ID"]);
  });

  test("the shell wins over the file", () => {
    const id = "999-shell.apps.googleusercontent.com";
    assert.equal(deploySettings({ GOOGLE_WEB_CLIENT_ID: id }, GOOD).GOOGLE_WEB_CLIENT_ID, id);
  });

  test("a missing one stops the deploy, and every missing one is named", () => {
    assert.throws(() => deploySettings({}, { ...GOOD, GOOGLE_WEB_CLIENT_ID: "" }), /GOOGLE_WEB_CLIENT_ID is not set: Google Drive/);
    assert.throws(() => deploySettings({ ANDROID_CERT_SHA256: " " }, GOOD), /ANDROID_CERT_SHA256 is not set: passkeys/);
    assert.throws(() => deploySettings({}, {}), /GOOGLE_WEB_CLIENT_ID[^]*ANDROID_CERT_SHA256/);
  });

  test("so does a malformed one, or the browser tests' client ID", () => {
    assert.throws(() => deploySettings({}, { ...GOOD, GOOGLE_WEB_CLIENT_ID: "abc" }), /isn't an OAuth client ID/);
    assert.throws(() => deploySettings({}, { ...GOOD, GOOGLE_WEB_CLIENT_ID: "1234-e2etest.apps.googleusercontent.com" }), /browser tests/);
    assert.throws(() => deploySettings({}, { ...GOOD, ANDROID_CERT_SHA256: "AB:CD" }), /SHA-256 fingerprint/);
  });
});

test("the Cloudflare account: the only one, or the one asked for, never a guess", () => {
  const [a, b] = [{ id: "a1", name: "Mine" }, { id: "b2", name: "Work" }];
  assert.equal(pickAccount([a]), a);
  assert.equal(pickAccount([a, b], "b2"), b);
  assert.throws(() => pickAccount([a, b]), /several Cloudflare accounts[^]*a1 {2}Mine[^]*b2 {2}Work/);
  assert.throws(() => pickAccount([a], "b2"), /isn't one of this login's/);
  assert.throws(() => pickAccount([]), /no account/);
});

describe("the build's contents", () => {
  const dirs: string[] = [];
  after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  /** A public-store/ whose app config is `extra`, escaped as Expo bakes it. */
  function build(extra: Record<string, string>, prints: string | undefined = PRINT) {
    const out = mkdtempSync(join(tmpdir(), "pernce-deploy-"));
    dirs.push(out);
    mkdirSync(join(out, "app", "_expo", "static"), { recursive: true });
    mkdirSync(join(out, ".well-known"));
    writeFileSync(join(out, "app", "_expo", "static", "entry.js"), `x=${JSON.stringify(JSON.stringify({ extra }))};y.googleWebClientId;`);
    for (const [name, body] of Object.entries(wellKnownFiles({ ANDROID_CERT_SHA256: prints }))) writeFileSync(join(out, ".well-known", name), body as string);
    return out;
  }
  const extra = { syncUrl: "https://api.pernce.com", googleWebClientId: GOOD.GOOGLE_WEB_CLIENT_ID, passkeyRpId: "pernce.com" };

  test("the right build passes", () => checkBuild(build(extra), GOOD, "pernce.com"));

  test("another server, another or no client ID, or another passkey domain stops it", () => {
    const noId = { syncUrl: extra.syncUrl, passkeyRpId: extra.passkeyRpId };
    assert.throws(() => checkBuild(build({ ...extra, syncUrl: "http://localhost:3010" }), GOOD, "pernce.com"), /syncUrl is http:\/\/localhost:3010/);
    assert.throws(() => checkBuild(build({ ...extra, googleWebClientId: "1234-e2etest.apps.googleusercontent.com" }), GOOD, "pernce.com"), /googleWebClientId is 1234-e2etest/);
    assert.throws(() => checkBuild(build(noId), GOOD, "pernce.com"), /googleWebClientId is missing/);
    assert.throws(() => checkBuild(build({ ...extra, passkeyRpId: "money.example" }), GOOD, "pernce.com"), /passkeyRpId is money.example/);
  });

  test("so does a missing or incomplete assetlinks.json", () => {
    assert.throws(() => checkBuild(build(extra, ""), GOOD, "pernce.com"), /assetlinks.json is missing/);
    const other = PRINT.replace("14:", "15:");
    assert.throws(() => checkBuild(build(extra, other), GOOD, "pernce.com"), /lacks the fingerprint 14:/);
  });
});
