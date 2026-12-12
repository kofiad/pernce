// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: a plain .mjs build script, no types.
import { fingerprint, wellKnownFiles } from "../scripts/well-known.mjs";

const PRINT = "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";

test("pernce.com's passkey files by default: the iOS app and pernce.vercel.app, no Android without a fingerprint", () => {
  const files = wellKnownFiles({});
  assert.deepEqual(Object.keys(files).sort(), ["apple-app-site-association", "webauthn"]);
  assert.deepEqual(JSON.parse(files["apple-app-site-association"]), { webcredentials: { apps: ["JMM68997D7.com.pernce.app"] } });
  assert.deepEqual(JSON.parse(files.webauthn), { origins: ["https://pernce.vercel.app"] });
});

test("a fork's own IDs and Android fingerprints", () => {
  const files = wellKnownFiles({
    APP_ID: "com.example.money",
    APPLE_TEAM_ID: "ABCDE12345",
    ANDROID_CERT_SHA256: `${PRINT}, ${PRINT.replace(/:/g, "").toLowerCase()}`,
    PASSKEY_ORIGINS: "https://money.example, https://staging.money.example/",
  });
  assert.deepEqual(JSON.parse(files["apple-app-site-association"]).webcredentials.apps, ["ABCDE12345.com.example.money"]);
  assert.deepEqual(JSON.parse(files["assetlinks.json"]), [
    {
      relation: ["delegate_permission/common.get_login_creds"],
      target: { namespace: "android_app", package_name: "com.example.money", sha256_cert_fingerprints: [PRINT, PRINT] },
    },
  ]);
  assert.deepEqual(JSON.parse(files.webauthn).origins, ["https://money.example", "https://staging.money.example"]);
});

test("bad values fail the build", () => {
  assert.throws(() => fingerprint("AB:CD"), /SHA-256/);
  assert.throws(() => wellKnownFiles({ APPLE_TEAM_ID: "nope" }), /team ID/);
  assert.throws(() => wellKnownFiles({ PASSKEY_ORIGINS: "http://pernce.vercel.app" }), /https origin/);
});
