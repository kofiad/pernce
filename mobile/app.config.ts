import type { ConfigContext, ExpoConfig } from "expo/config";

/** The public sync server (web/wrangler.jsonc), which builds sync with
 * unless SYNC_URL names another. */
const PUBLIC_SYNC_URL = "https://api.pernce.com";

/** SYNC_URL as an origin without a trailing slash; PUBLIC_SYNC_URL if
 * unset; "same-origin" kept as is (a web build that syncs with the origin
 * serving it, like the personal instance's: src/lib/syncFeature.ts). Fails
 * the build on anything else, so a typo doesn't ship. */
function syncUrl(value: string | undefined): string {
  if (!value?.trim()) return PUBLIC_SYNC_URL;
  if (value.trim() === "same-origin") return "same-origin";
  const url = (() => {
    try {
      return new URL(value.trim());
    } catch {
      return null;
    }
  })();
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new Error(`SYNC_URL must be an http(s) address like https://sync.example.com, got "${value}".`);
  }
  return url.href.replace(/\/+$/, "");
}

/** An env var that must match `pattern` when set; fails the build otherwise. */
function checked(name: string, pattern: RegExp, example: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (!pattern.test(value)) throw new Error(`${name} must look like ${example}, got "${value}".`);
  return value;
}

/** Who the app is, so a fork can build its own without editing app.json
 * (TRADEMARKS.md: a published build needs its own name, icon and IDs):
 *
 * - APP_ID: the iOS bundle ID and Android package (app.json: com.pernce.app).
 *   Reverse-DNS, Android's rules: letters, digits and _, each part starting
 *   with a letter. Changing it makes a different app on the phone.
 * - EAS_OWNER: the Expo account EAS builds belong to (app.json: owner).
 * - EAS_PROJECT_ID: the EAS project (extra.eas.projectId, from `eas init`).
 *
 * Unset, app.json's values apply. Like SYNC_URL, they can live in
 * mobile/.env.local (.env.example). */
const APP_ID = checked("APP_ID", /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/, "com.example.money");
const EAS_OWNER = checked("EAS_OWNER", /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "your-expo-username");
const EAS_PROJECT_ID = checked("EAS_PROJECT_ID", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "a UUID from `eas init`");

/** GOOGLE_WEB_CLIENT_ID: the OAuth client ID ("Web application" type) from
 * the Google Cloud project for Drive backups on Android and the web (#36;
 * owner's setup: mobile/README.md, "Backups"). The web signs in with it;
 * Android finds its own client by package name and signing certificate and
 * passes this one along. Unset, Drive backups are hidden (lib/cloudProvider.ts),
 * as in a fork that hasn't set up Google; iOS uses iCloud either way. */
const GOOGLE_WEB_CLIENT_ID = checked("GOOGLE_WEB_CLIENT_ID", /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/, "123456789012-abc123.apps.googleusercontent.com");

/** PASSKEY_RP_ID: the domain passkey-protected backups (#37) belong to,
 * pernce.com by default. The apps prove it through that domain's
 * /.well-known/apple-app-site-association (webcredentials) and
 * /.well-known/assetlinks.json, which must list this build's App ID and
 * signing certificate (web/scripts/well-known.mjs; mobile/README.md,
 * "Backups"). A fork sets its own domain, or passkeys there fail and the
 * recovery key is the only way to open its backups. */
const PASSKEY_RP_ID = checked("PASSKEY_RP_ID", /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, "money.example.com") ?? "pernce.com";

/** An on/off env var: 1 or 0, off when unset. Fails the build on anything
 * else, so a typo doesn't ship. */
function flag(name: string): boolean {
  const value = process.env[name]?.trim();
  if (!value || value === "0") return false;
  if (value === "1") return true;
  throw new Error(`${name} must be 1 or 0, got "${value}".`);
}

/** IOS_FREE_TEAM=1: an iOS build signed with a free Apple ID (a "personal
 * team"), which Apple doesn't let use iCloud, push or associated domains:
 * with any of those entitlements, signing fails. The build leaves them out,
 * so it has no iCloud backups and no passkeys (both hidden:
 * src/lib/cloudProvider.ts, passkeys.ts) and no silent push (src/lib/push.ts
 * falls back to syncing on open and in the background task).
 * scripts/ios-device-install.sh sets it; EAS builds don't. */
const IOS_FREE_TEAM = flag("IOS_FREE_TEAM");

/** One build, with sync (#38). SYNC_URL is the server new sign-ins start
 * with: https://api.pernce.com unless set; `same-origin` for a web build
 * served by its own sync server (the personal instance on Vercel:
 * web/package.json build:app). Expo reads it from mobile/.env.local too
 * (.env.example). */
const SYNC_URL = syncUrl(process.env.SYNC_URL);

/** WEB_BASE_URL: the path the web export is served under, e.g. `/app` when
 * the site's landing page owns `/` (web/scripts/build-store-app.mjs sets it).
 * Unset, the app is served from `/`. Goes into `experiments.baseUrl`, which
 * prefixes every URL the export makes; src/lib/webBase.ts reads it back. */
function webBaseUrl(value: string | undefined): string | undefined {
  const v = value?.trim();
  if (!v || v === "/") return undefined;
  if (!/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(v)) {
    throw new Error(`WEB_BASE_URL must look like /app (no trailing slash), got "${value}".`);
  }
  return v;
}
const WEB_BASE_URL = webBaseUrl(process.env.WEB_BASE_URL);

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  ...(EAS_OWNER ? { owner: EAS_OWNER } : {}),
  ...(WEB_BASE_URL ? { experiments: { ...config.experiments, baseUrl: WEB_BASE_URL } } : {}),
  ios: {
    ...config.ios,
    ...(APP_ID ? { bundleIdentifier: APP_ID } : {}),
    // Passkeys for backups (#37): the app may use pernce.com's passkeys.
    ...(IOS_FREE_TEAM ? {} : { associatedDomains: [...(config.ios?.associatedDomains ?? []), `webcredentials:${PASSKEY_RP_ID}`] }),
    // Silent sync wake-ups arrive as content-available pushes (#32), which
    // iOS delivers only to an app that declares this background mode.
    ...(IOS_FREE_TEAM
      ? {}
      : { infoPlist: { ...config.ios?.infoPlist, UIBackgroundModes: [...((config.ios?.infoPlist?.UIBackgroundModes as string[] | undefined) ?? []), "remote-notification"] } }),
  },
  android: { ...config.android, ...(APP_ID ? { package: APP_ID } : {}) },
  plugins: [
    // First, so it runs after expo-notifications' plugin (see the file).
    ...(IOS_FREE_TEAM ? ["./plugins/withoutPushEntitlement"] : []),
    ...(config.plugins ?? []),
    // One background task syncs and makes automatic iCloud backups
    // (src/lib/backgroundTask.ts).
    "expo-background-task",
    // Automatic encrypted backups to the app's iCloud Drive container (#35).
    // The container is iCloud.<bundle ID>, so a fork with its own APP_ID gets
    // its own; it has to be added to the App ID in the Apple Developer
    // portal (mobile/README.md, "Backups"). Google Drive (#36) needs no
    // plugin: Google sign-in has no Firebase here, and package.json keeps it
    // out of the iOS build.
    ...(IOS_FREE_TEAM ? [] : ["react-native-cloud-storage"]),
    // Android's own device backup leaves the database out, in every build (#36).
    "./plugins/withBackupRules",
    // Without it, Android release builds crash on launch (see the file).
    "./plugins/withRoomKeepRule",
    [
      "expo-secure-store",
      // Its Android backup rule is in plugins/withBackupRules.js, with the database's.
      { configureAndroidBackup: false, faceIDPermission: "Pernce uses Face ID to unlock the app and to approve changes to your linked devices." },
    ],
    // Scanning the code that links a device (sync v2). No microphone.
    [
      "expo-camera",
      { cameraPermission: "Pernce uses the camera to scan the code that links a device to your sync.", microphonePermission: false, recordAudioAndroid: false },
    ],
    // Silent push to wake other devices after a sync batch (#32). No
    // visible notifications, so no icon/sound/permission copy here.
    ...(IOS_FREE_TEAM ? [] : ["expo-notifications"]),
  ],
  extra: {
    ...config.extra,
    ...(EAS_PROJECT_ID ? { eas: { ...config.extra?.eas, projectId: EAS_PROJECT_ID } } : {}),
    syncUrl: SYNC_URL,
    ...(GOOGLE_WEB_CLIENT_ID ? { googleWebClientId: GOOGLE_WEB_CLIENT_ID } : {}),
    passkeyRpId: PASSKEY_RP_ID,
    ...(IOS_FREE_TEAM ? { iosFreeTeam: true } : {}),
  },
});
