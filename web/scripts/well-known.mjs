// SPDX-License-Identifier: AGPL-3.0-only
// pernce.com's /.well-known/ files for passkey-protected backups (#37),
// written into public-store/.well-known/ by build-store-app.mjs:
//
//   apple-app-site-association  lets the iOS app use pernce.com's passkeys
//                               (webcredentials; the app's entitlement is
//                               webcredentials:pernce.com, app.config.ts)
//   assetlinks.json             the same for the Android app
//                               (delegate_permission/common.get_login_creds)
//   webauthn                    related origins: lets the personal web app on
//                               pernce.vercel.app use pernce.com passkeys
//
// The values come from the environment, so a fork builds its own:
//
//   APP_ID               iOS bundle ID and Android package (com.pernce.app)
//   APPLE_TEAM_ID        the Apple Developer team (JMM68997D7)
//   ANDROID_CERT_SHA256  the Android signing certificates' SHA-256
//                        fingerprints, comma-separated (AA:BB:… or hex): the
//                        Play app-signing key and the upload/EAS key. Unset,
//                        assetlinks.json isn't written and passkeys on
//                        Android fail (the recovery key still works).
//   PASSKEY_ORIGINS      other web origins that use pernce.com passkeys,
//                        comma-separated (https://pernce.vercel.app)
//
// mobile/README.md, "Backups", has the owner's steps.

import { URL } from "node:url";

const list = (v) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** "aabb…" or "AA:BB:…" -> "AA:BB:…" (32 bytes), or throws. */
export function fingerprint(value) {
  const hex = value.replace(/:/g, "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) throw new Error(`ANDROID_CERT_SHA256: "${value}" isn't a SHA-256 fingerprint (64 hex digits).`);
  return hex.match(/../g).join(":");
}

/** { relative path: file contents } */
export function wellKnownFiles(env = process.env) {
  const appId = env.APP_ID?.trim() || "com.pernce.app";
  const team = env.APPLE_TEAM_ID?.trim() || "JMM68997D7";
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error(`APPLE_TEAM_ID: "${team}" isn't a 10-character Apple team ID.`);
  const prints = list(env.ANDROID_CERT_SHA256).map(fingerprint);
  const origins = list(env.PASSKEY_ORIGINS ?? "https://pernce.vercel.app").map((o) => {
    const u = new URL(o);
    if (u.protocol !== "https:" || u.origin !== o.replace(/\/$/, "")) throw new Error(`PASSKEY_ORIGINS: "${o}" isn't an https origin.`);
    return u.origin;
  });
  const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
  const files = {
    "apple-app-site-association": json({ webcredentials: { apps: [`${team}.${appId}`] } }),
    webauthn: json({ origins }),
  };
  if (prints.length) {
    files["assetlinks.json"] = json([
      {
        relation: ["delegate_permission/common.get_login_creds"],
        target: { namespace: "android_app", package_name: appId, sha256_cert_fingerprints: prints },
      },
    ]);
  }
  return files;
}
