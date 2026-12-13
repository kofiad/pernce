# Pernce mobile

The offline-first iOS/Android app (and the web app). The sync design is in
`../docs/sync.md`; `../docs/mobile-scope.md` is the original planning
document, kept for history.

This is an Expo (SDK 58) app with Expo Router; screens live in `src/app/`.
Shared money logic comes from `../core` (`@pernce/core`), linked
with a `link:` dependency rather than the root pnpm workspace so this app
keeps its own React version.

```bash
cd mobile
pnpm install
pnpm expo run:android  # or run:ios (Xcode, Mac only): builds and installs the dev build
pnpm expo start        # later runs: the dev build connects to this
pnpm run typecheck     # app + Node test code
pnpm run lint
pnpm test              # data-layer and sync-engine tests in Node
```

Add dependencies with `pnpm expo install <package>`, not `pnpm add`, so
you get versions that match the Expo SDK. `AGENTS.md` has more Expo
conventions.

## Development build (not Expo Go)

The app uses a native module that Expo Go doesn't include, so it runs as
its own development build:

- `expo-quick-actions`: the Expense / Income / Transfer home-screen
  shortcuts (long-press the app icon).

Building it on your own machine is free: `pnpm expo run:android` needs
Android Studio, and `pnpm expo run:ios` needs Xcode on a Mac. Without
those, `eas build --profile development` builds one in the cloud (counts
against the EAS free allowance). The dev build gets Face ID for the app
lock, which Expo Go couldn't.

`ios/` and `android/` are generated (`pnpm expo prebuild`) and never
committed; native settings live in `app.json` plugins.

### App ID, EAS project and the old name

The native ID (iOS bundle ID and Android package) is `com.pernce.app`.
Releases before 2026.11 used `com.kofiad.perance`; a different ID is a
different app, so a build with the current ID installs next to an old copy
rather than over it. To move your data, export a backup in the old app (Settings → Your data
→ Export backup), then import it in the new one (Import JSON backup), or
sign in to sync in the new app and let it pull. To keep upgrading an old
copy in place instead, build with `APP_ID=com.kofiad.perance`.

A fork you publish needs its own identity (`TRADEMARKS.md`). Set it without
editing `app.json`, in the shell or `mobile/.env.local` (`.env.example`):
`APP_ID` (bundle ID and package), `EAS_OWNER` (your Expo account) and
`EAS_PROJECT_ID` (from `eas init`); `app.config.ts` checks their format and
stops the build on a bad value.

The app was formerly called Perance (display name, slug and scheme are now
`pernce`). Copies installed under the old ID keep their data in
`perance.db` when that file exists (`src/db/databaseName.ts`; fresh
installs use `pernce.db`), and the background task keeps the name
`perance-sync`, so an old copy built with its old ID still upgrades in
place. Sync
secrets moved to `pernce.sync.*` keychain keys and the server's sync tables
were emptied (owner procedure: `docs/web-deployment.md`, "Upgrading to the
Pernce rename"): after upgrading, the app drops its stale sync bookkeeping
(local data stays) and you register sync again. Exporting a backup first is
a sensible precaution; backups from before the rename still import.
`app.json` has the EAS project's ID (`extra.eas.projectId`). A fork sets its
own with `EAS_PROJECT_ID`.

### Installing on an iPhone without SideStore

`TEAM_ID=<team id> pnpm run ios:device` builds a Release app signed with a
free Apple ID (add it in Xcode > Settings > Accounts) and installs it on
the connected iPhone. SideStore installs apps as `<bundle id>.<team id>`,
so the script signs with that same ID: it updates a SideStore-installed
copy in place and keeps its data. The team ID is the suffix shown by
`xcrun devicectl device info apps --device <udid>`. A free signature
lasts 7 days; rerun the script to refresh it.

Apple doesn't let a free Apple ID sign iCloud, push or associated domains,
so the script sets `IOS_FREE_TEAM=1` (`app.config.ts`), which leaves those
entitlements out. That build has no automatic iCloud backups and no passkeys
(both are hidden) and no silent push; it still syncs on open, after an edit
and in the background task, and Your data → Export backup still works. With
a paid team, set `IOS_FREE_TEAM=0` to keep them.

Before installing, the script runs `scripts/check-ios-symbols.sh` on the
built app. Some Expo modules ship precompiled, and one built against another
version of `expo-modules-core` or React Native still builds and signs but
crashes on open ("Symbol not found"). The check finds that and stops, so the
copy on the phone stays. The fix is usually `pnpm expo install --fix`.

## Sync

Sync is free and in every build (#38). The design is in `../docs/sync.md`
(summary) and `../docs/sync-v2-plan.md` (the details). There's no password:
a device joins an account by scanning a code from one that already syncs
(or by recovery with the email and the recovery key, which is also how a
second browser joins without a phone, #77). The server is a relay
(`web/`) that only ever sees ciphertext.

`SYNC_URL` is the server new sign-ins start with (`app.config.ts` bakes it
into `extra.syncUrl`):

- unset: <https://api.pernce.com>, the public API Worker
  (`web/wrangler.jsonc`; `../docs/web-deployment.md`). The store builds,
  phone and web (`build:store-app`), use it.
- `same-origin`: the page's own origin, for a web build served by its own
  sync server: the personal instance's `build:app` on Vercel. On phones it
  means no default, so the create-account screen asks for the address.
- any other `http(s)` address: that server, e.g. your own deployment of
  `web/`. The build stops on anything else.

Set it in the shell, or once in `mobile/.env.local` (copy `.env.example`),
which Expo reads for every command, native builds and `expo export`
included (so a local web export talks to that server unless you override
`SYNC_URL`). `ios:device:personal` builds for the personal instance:

```bash
TEAM_ID=JMM68997D7 pnpm run ios:device:personal   # SYNC_URL=https://pernce.vercel.app unless set
```

A device that already syncs keeps the server it signed in with (stored on
the device), whatever the build's default. Every build has the sync native
modules (`expo-secure-store`, `expo-camera` for scanning link codes, with
their config plugins), `expo-background-task` and `expo-task-manager` (one
background task syncs and makes automatic backups,
`src/lib/backgroundTask.ts`), and `react-native-cloud-storage` with its
iCloud entitlement (see "Backups"). The wiring:

- `src/lib/syncV2.ts`: where the device keys live (SecureStore on phones,
  with the admin key behind the phone's unlock; non-extractable WebCrypto
  keys in IndexedDB on the web, `src/lib/webDeviceKeys.ts`, with raw keys
  in `localStorage` only where the browser lacks WebCrypto Ed25519/X25519),
  the API client and when to sync (the background task in
  `src/lib/backgroundTask.ts`, in every build, calls it and never rotates
  keys); the one-time cleanup of sync v1's state and keychain items
- `src/lib/syncFeature.ts`: `SYNC_URL`, the build's default server
- `src/components/Sync*.tsx`, `LinkedDevices.tsx`, `useSyncRefresh.tsx`:
  the sync screens (English only for now: a launch blocker,
  `../docs/web-deployment.md`), linking and the camera scanner,
  linked devices, the Settings group, onboarding and pull-to-refresh

The sync logic is in `src/sync/` and, like `src/data/`, has no React
Native imports, so it's safe to import anywhere:

- `keys.ts`: Ed25519, X25519, XChaCha20-Poly1305 (@noble), envelopes,
  recovery, sealing batches and handoffs
- `v2/api.ts`: the HTTP client; device-signed tokens
- `v2/account.ts`: create, link (both directions), devices, rotation,
  recovery, start over
- `v2/trust.ts`: what the device checks before it believes the server
- `v2/relay.ts`: batches, hash chains, handoffs; `v2/engine.ts`: one run
- `v2/store.ts`: the v2 state in `meta`; `state.ts`: the server and push mark
- `merge.ts`: last writer wins, and collision settling
- `outbox.ts`: which local rows still need sending, and the ones too large
- `collections.ts`: what each table's records carry; `recoveryKey.ts`

Its tests run in Node (`pnpm test`); the client against the real server is
`pnpm --filter @pernce/web test:client` (from the repo root).

## Backups

Every build makes encrypted backups (`../docs/backup-format.md`): a file to
share from Your data (M25d) on every platform, and automatic backups to the
user's own cloud: iCloud Drive on iPhone and iPad (#35), Google Drive on
Android and the web (#36; design M39–M40a), and a passkey can open
them as well as the recovery key (#37, below). `src/lib/cloudProvider.ts`
picks the cloud. A build without `GOOGLE_WEB_CLIENT_ID` has no automatic
backups off iOS, and the Backups screen and its entry points are hidden
there.

- **Where**: on iOS, the app's own iCloud container, `iCloud.<bundle ID>`
  (so `iCloud.com.pernce.app`, or the fork's own with `APP_ID`), written
  with `react-native-cloud-storage` in its `app_data` scope, so the files
  don't show in the Files app. Its config plugin adds the iCloud
  entitlement in both builds. On Android and the web, the app's hidden
  `appDataFolder` in the user's Google Drive (scope `drive.appdata`, which
  Google lists as non-sensitive), through the same library's Drive client
  (plain `fetch`). The folder doesn't show in Drive, but counts against the
  account's storage.
- **Two generations**: `pernce-backup.bin` and `pernce-backup.prev.bin`.
  The current file is copied to the previous one, then the new one is
  written, so a failed write always leaves a complete backup
  (`src/data/cloudBackup.ts`, `writeGenerations`). A damaged current file
  isn't copied over a good previous one, and restore falls back to it.
- **When**: after changes (once they settle for a minute), at most once a
  day; on going to the background; in the background task (phones); and
  "Back up now". A failure is retried at most hourly. The rules are in
  `src/data/cloudBackup.ts` (tested in Node); `src/lib/cloudBackups.ts`
  does the cloud side. A browser has no background task: the web backs up
  while the app is open.
- **Google sign-in**: on Android, `@react-native-google-signin/google-signin`
  (its free API, no Firebase, no config plugin; `package.json` keeps it out
  of the iOS build), `src/lib/googleAuth.android.ts`. Play services keep the
  session, so automatic and background backups sign in silently. On the
  web, `src/lib/googleAuth.web.ts`: OAuth's token flow by **full-page
  redirect**, not Google Identity Services' popup. The app is cross-origin
  isolated (COOP `same-origin`, for expo-sqlite), and under that a popup
  can't hand the token back. The page saves its database, goes to Google,
  and comes back to the app's root with the token in the URL fragment, then
  carries on with what was asked (back up, turn on, restore) on the screen
  it was asked from. The token lasts an hour and is kept in localStorage
  until then. Automatic backups never sign in: after the hour they record
  "signed out", and the Backups screen asks (M39d). A signed-in account is
  shown on the Backups screen, with "Use another account" (M39c).
- **Errors**: iCloud: writing only puts the file in the local container;
  iOS uploads it later. A full iCloud is reported only on the file
  (`NSUbiquitousFileNotUploadedDueToQuotaError`), which the library doesn't
  expose, so the local Expo module `modules/pernce-icloud` (Swift, iOS only)
  reads the upload state and error. The app asks on start, on coming back
  and every 10 s while the Backups screen is open, and shows "Couldn’t back
  up" with the reason (full, signed out, unavailable) and the last good
  backup's time (M39b). Until the upload is confirmed the card says
  "Waiting to upload". Google Drive: a write is the upload, so the answer
  is immediate: a full Drive (`storageQuotaExceeded`), signed out (no token,
  or a 401, which also drops the token), or unreachable (network, rate
  limits).
- **Restore**: on a fresh iOS install the app looks in iCloud (for up to
  8 s) before the welcome screen and offers the backup (M40). Drive can't be
  looked in before a sign-in, so on Android and the web the welcome screen
  has "Restore from Google Drive" (M40a): it signs in, then offers the
  backup (M40), or says there is none and signs out, so a second try shows
  the account chooser. The recovery key opens it. Its profile sets up the
  app; if the backup recorded a sync account, the
  app then offers to link this device (M29), and says what skipping costs.
  A restored device keeps the key's public values and turns automatic
  backups on.
- **The phone's own backup**: on iOS, while automatic backups are on, the
  database folder is marked "excluded from backup" (the same module), so
  the iCloud/Finder device backup holds no plaintext copy; turning them off
  includes it again. This follows WhatsApp's advice (research §4.1). The
  cost: restoring a whole iPhone from its device backup doesn't bring
  Pernce's data back by itself; the app finds the encrypted backup instead
  (M40), which needs the recovery key. On Android this can't change while
  the app runs, so `plugins/withBackupRules.js` leaves the database out of
  Auto Backup and device-to-device transfer **always**, in every build:
  expo-sqlite's `files/SQLite` folder, the `database` domain, and
  expo-secure-store's preferences (its own rule, so its plugin's
  `configureAndroidBackup` is off). Other app data is still backed up.
  `allowBackup` stays true. A new Android phone gets Pernce's data from the
  Drive backup (M40a) or sync, never from the device backup.
- **Known limit**: two devices on one Apple ID, or on one Google account,
  that both back up share the same files, and the last to write wins. With
  sync they hold the same data; without it, turn backups on on one of them.

**Owner's steps, iCloud**: in the Apple Developer portal, create the iCloud
container `iCloud.<bundle ID>`, enable the iCloud capability on the App ID
and assign the container to it, then rebuild (the provisioning profile has
to include it, or signing fails).

**Owner's steps, Google Drive** (once; a fork does the same with its own
project):

1. In the [Google Cloud console](https://console.cloud.google.com/), create
   a project (e.g. "Pernce") and enable the **Google Drive API**.
2. **OAuth consent screen** (Google Auth Platform → Branding): app name
   Pernce, the support email, the logo, the home page
   `https://pernce.com`, the privacy policy URL, and `pernce.com` (and
   `pernce.vercel.app` if the personal web app backs up) as authorized
   domains. Data access: add only `.../auth/drive.appdata`. It's
   non-sensitive, so publishing to production needs only the basic
   verification (no security assessment). Until it's published, add your
   test accounts under Audience.
3. **Web client** (Clients → Create → Web application): authorized
   JavaScript origins `https://pernce.com` and `https://pernce.vercel.app`
   (and `http://localhost:8081` for `expo start --web`); authorized
   redirect URIs are the app's root on each, with the trailing slash:
   `https://pernce.com/app/`, `https://pernce.vercel.app/` (and
   `http://localhost:8081/`). Its client ID is `GOOGLE_WEB_CLIENT_ID`.
4. **Android client** (Clients → Create → Android): package `com.pernce.app`
   (or the fork's `APP_ID`) and the SHA-1 of each signing certificate: the
   EAS/Play upload key (`eas credentials`), Google Play's app signing key
   (Play Console → App integrity), and the debug keystore for dev builds
   (`keytool -list -v -keystore ~/.android/debug.keystore -storepass
   android`). Nothing from it goes in the app: Google matches the app by
   package and certificate.
5. Set `GOOGLE_WEB_CLIENT_ID` wherever the app is built: `mobile/.env.local`
   for local builds, EAS environment variables for phone builds, and the
   environment of `build:app` (Vercel) and `build:store-app` (pernce.com)
   for the web exports. It's public (it ships in the app), not a secret.
   After changing it, export with `--clear` once: Metro can keep the old
   app config in its cache.

### Passkeys (#37)

A passkey can open backups as well as the recovery key (design M39e–M39g,
M40b; format in `../docs/backup-format.md`). There's no server involved,
and no WhatsApp-style server key: the passkey belongs to the `pernce.com`
relying party (`PASSKEY_RP_ID`, `app.config.ts`) only so that its WebAuthn
**PRF** output can be derived from. Turning it on (Backups → "Passkey", or
"Also protect with a passkey" on M39a) creates a passkey, unlocks it once
if creation didn't return PRF (Android, most browsers), and keeps only the
derived X25519 public key and MAC key (`backup_passkey` meta), so automatic
and background backups seal to it without a Face ID prompt. Every backup,
cloud or shared file, then has a `passkey` method beside the `recovery` one.
Restoring with "Use a passkey instead" (M40, and the file restore M25e)
asks for that passkey, opens the backup with PRF alone, and keeps the
passkey's values plus the recovery key's public values that the backup
carries, so the new device's backups open with both. The recovery key
stays mandatory: it's the only way in if the passkey is lost.

- **Where it works**: iOS 18+, Android 14+ (API 34), and browsers whose
  `PublicKeyCredential.getClientCapabilities()` reports `extension:prf`
  (`src/lib/passkeys.ts`, `passkeys.web.ts`; the shared flow is
  `passkeysShared.ts`). Anywhere else every passkey control is hidden,
  with no message (M39g). A provider without PRF (some third-party
  password managers, a security key without hmac-secret) gets M39f's card
  and backups carry on with the recovery key.
- **Native**: `react-native-passkeys` (ASAuthorization, Credential Manager).
  The iOS entitlement `webcredentials:<PASSKEY_RP_ID>` comes from
  `app.config.ts`; the domain has to serve the association files below.
- **Web**: WebAuthn called directly. The store app on `pernce.com/app` is
  in the relying party's domain. The personal app on `pernce.vercel.app` is
  allowed by `https://pernce.com/.well-known/webauthn` (related origin
  requests, Chrome and Safari 18+); a browser without that support fails
  the passkey and keeps the recovery key. On `localhost` the relying party
  is `localhost` (dev and the Playwright test).
- **Residual risk** (research §6, §7.4): the passkey and the backup sit with
  the same provider (iCloud Keychain and iCloud Drive, or Google Password
  Manager and Drive). Both are end-to-end encrypted by the provider, but
  whoever controls the account controls both.

**Owner's steps, passkeys** (pernce.com's `/.well-known/` files are written
by `web/scripts/well-known.mjs` during `build:store-app`; set these in its
environment):

1. `APPLE_TEAM_ID` (default `JMM68997D7`) and `APP_ID` (default
   `com.pernce.app`) give `apple-app-site-association`
   (`webcredentials.apps`). Rebuild the iOS app after any change to the
   entitlement; Apple's CDN caches the file, so allow time after a deploy.
2. `ANDROID_CERT_SHA256`: the SHA-256 fingerprints of every signing
   certificate, comma-separated: Google Play's app signing key (Play
   Console → App integrity), the upload/EAS key (`eas credentials`), and
   the debug keystore for dev builds. Without it, `assetlinks.json` isn't
   written and passkeys fail on Android (no crash: the recovery key still
   works).
3. `PASSKEY_ORIGINS` (default `https://pernce.vercel.app`): other web
   origins allowed to use pernce.com passkeys.
4. Deploy pernce.com (`deploy:store-app`), then check
   `https://pernce.com/.well-known/apple-app-site-association` and
   `/.well-known/assetlinks.json` return JSON.

A fork sets `PASSKEY_RP_ID` to its own domain and serves the same files
there.

Testing passkeys needs two real devices on the same iCloud Keychain or
Google account: turn the passkey on and back up on one; on the other,
install, restore with "Use a passkey instead". The web is covered by
`web/tests/e2e-backup/passkey.spec.ts` (Chromium's virtual authenticator
with PRF; a wiped browser stands in for the new device).

Testing on iOS needs a real iPhone signed in to iCloud: back up, delete the
app, reinstall, restore. To see the quota error, fill the iCloud storage
(or use an account on the free 5 GB) and back up. On Android, a real phone
with a Google account: back up, uninstall, reinstall, "Restore from Google
Drive". The web is covered by Playwright (`pnpm run test:e2e-backup` after
`pnpm run build:app:e2e`, `web/tests/e2e-backup`), with Google's sign-in
page and the Drive API mocked at the network layer; a real sign-in needs
the web client above.

## Web

The app also runs in a browser, as the web app: same screens,
same data (it signs in to sync and decrypts locally). Below 768px wide it
is the phone layout; from 768 the tab dock becomes a rail, and from 1024 a
sidebar, with wide pages and sheets as dialogs (`docs/design/`, Responsive
Behavior; `src/lib/layout.ts`). Phones always get the phone layout: the
wide layouts depend only on the browser's width, never on the build.

```bash
SYNC_URL=http://localhost:3000 pnpm expo start --web   # dev server
pnpm expo export -p web      # static build in dist/ (syncs with api.pernce.com)
```

The personal sync server hosts its own web app: its Vercel build runs the
export with `SYNC_URL=same-origin` into `web/public/` (`pnpm --filter
@pernce/web build:app`) and serves it
at <https://pernce.vercel.app>, next to the API, with an SPA fallback and
the headers below (`web/vercel.json`; the local Node server,
`web/src/web-app-files.ts`, does the same). So the hosted app syncs with
its own origin (`window.location.origin`, `src/lib/syncFeature.ts`), and
needs no CORS. The dev server is on another port: point it at the server
with `SYNC_URL`, and the server allows its origin with `ALLOWED_ORIGINS`
(`web/.env.example`). `docs/development.md`, "Local setup (server)", has
both, and the production-like check.

The **store** web export is the public web app at
<https://pernce.com/app> (see `docs/web-deployment.md`; the landing page is
at `/`): `pnpm --filter @pernce/web build:store-app` (`SYNC_URL` forced to
`https://api.pernce.com`, which allows `https://pernce.com` by CORS,
`web/wrangler.jsonc`) writes it into
`web/public-store/app/` with the same PWA files, plus `_headers` with the
headers below. A Cloudflare Workers static-assets Worker serves it
(`web/wrangler.app.jsonc`; `web/cloudflare/site-worker.ts` does the SPA
fallback for `/app/*`).

**`WEB_BASE_URL`** (build time, like `SYNC_URL`; read in `app.config.ts`)
is the path the web export is served under. Unset, the app is at `/` (the
personal build). `build:store-app` sets it to `/app`, which becomes
`experiments.baseUrl`: Expo prefixes the bundle, font, wasm and worker URLs
with it, and exposes it as `process.env.EXPO_BASE_URL` (`src/lib/webBase.ts`
reads it for the service worker). `scripts/pwa.mjs <dir> /app` does the same
for what it adds: the manifest (`start_url` and `scope` `/app/`, icons), the
precache list and navigation key (`/app/index.html`), and the cache name
(`pernce-app-<hash>`, so the retire worker at the site root can tell it from
the old root-scoped `pernce-<hash>` caches). The worker is registered at
`/app/sw.js` with scope `/app/`. IndexedDB belongs to the origin, so data
saved before the move to `/app` is still there.

What differs on web:

- **Database**: expo-sqlite runs SQLite as WebAssembly in a worker. Its
  synchronous API needs `SharedArrayBuffer`, so pages must be cross-origin
  isolated (`Cross-Origin-Embedder-Policy: require-corp`,
  `Cross-Origin-Opener-Policy: same-origin`; `web/vercel.json`,
  `web/cloudflare/_headers` and the Node server send them, and `metro.config.js` adds them to the dev server). Each
  synchronous call spins the page's main thread until the worker answers,
  and with the database in OPFS that deadlocks in Safari (the worker's OPFS
  write waits on the spinning main thread). So `src/db/client.web.ts`
  keeps the database **in memory** and saves the whole file to IndexedDB
  (`src/db/webStore.ts`) 300 ms after each change, every 2 s if something
  changed without notifying, and when the page is hidden; it loads it from
  there at start. A tab killed within those 300 ms loses that change.
  Older databases lived in OPFS (`expo-sqlite/`, wa-sqlite's
  AccessHandlePoolVFS); the first start reads that file straight from the
  pool files (`src/db/legacyPool.ts`, without SQLite), moves it to
  IndexedDB and deletes the pool. If it has unfinished changes (a hot
  journal) or fails `quick_check`, the app doesn't start empty: it shows the
  recovery screen ("Which copy it starts from", below). expo-sqlite's worker still creates an empty pool at
  start; nothing uses it. One tab at a time: a Web Lock (`pernce-db`);
  a second tab says so and takes over when the first one closes.
- **Synchronous calls**: expo-sqlite gives each one 15 seconds (since
  58.0.18; before, about 16 ms, which needed a patch here), then throws
  "Sync operation timeout". The page is frozen while a call waits. One made
  before the worker has loaded SQLite throws at once, so the database is
  opened with the async calls (`src/db/client.web.ts`).
- **Loading the saved database**: expo-sqlite 58 (as of 58.0.19) passes
  `sqlite3_deserialize` 6 arguments where its WebAssembly build takes 8, so
  SQLite got the wrong sizes: once a reloaded database had to grow, writes
  went outside its memory ("Out of bounds memory access") and saves were
  cut short. `metro.config.js` swaps in a fixed `deserialize`
  (`patches/expo-sqlite/sqlite-api.ts`), tested against the real wasm in
  `src/db/deserialize.test.ts`. After an expo-sqlite upgrade, check
  whether it's still needed.
- **Browsers without OPFS** (private windows in some browsers; Playwright's
  WebKit): expo-sqlite's worker (as of 58.0.19) sets up OPFS first and
  doesn't start without it, even for an in-memory database.
  `metro.config.js` swaps in a pool that falls back to holding no files
  (`patches/expo-sqlite/AccessHandlePoolVFS.ts`), so the app opens and saves
  to IndexedDB as usual. Files held by another window still stop the start.
  Tested in `src/db/noOpfs.test.ts` and in browsers by
  `web/tests/e2e-sync/storage.spec.ts`. After an expo-sqlite upgrade, check
  whether it's still needed. A private window's data goes when it closes,
  and the app doesn't warn about that.
- **Damaged saved data**: every image is checked (its length against its
  header, then `quick_check` on a separate copy; `src/db/snapshotCheck.ts`)
  before it replaces the saved one, and again at start. A save
  (`src/db/saver.ts`) counts only once its IndexedDB transaction has
  committed. A failed write is tried again on a new connection. If an image
  about to be saved is damaged, or SQLite fails two saves in a row, saving
  stops, the last good copy stays and the app asks for a reload. An error
  while checking isn't damage: at start the check is tried twice, then the
  app offers a reload and a download, not "Start fresh".
- **Saves the browser refuses**: after three failed IndexedDB writes in a
  row the notification bell shows a warning with a backup export, and its
  panel opens by itself once (`src/components/NotificationPanel.tsx`),
  when nothing is being typed and no form or dialog is open. Saving goes on
  trying, and the warning goes when a save works. react-native-web's
  `Modal` takes focus as it opens, so the popover, and the sheet when it
  opens by itself, aren't Modals.
- **Which copy it starts from** (`src/db/startup.ts`): its own, else the one
  saved before the rename, else the old OPFS database. An older copy
  replaces nothing until it has passed its check, and the OPFS original is
  deleted only once a copy of it (with any unfinished journal) is in
  IndexedDB. A browser that won't open OPFS looks the same whether it's a
  private window or a passing failure, so the app starts empty there but
  remembers it (`legacy-unread`), and each later start looks again. An old
  database found then is used if the app was never set up since; otherwise
  it's kept as a staged copy, not shown. If there are copies but none is usable, the app doesn't start
  empty: "Start fresh" keeps them under `damaged-<time>...` keys in the same
  store, and starts empty from then on, and "Download damaged copy" saves
  them as files. "Delete all data" also deletes the copies set aside, a
  staged OPFS copy and the copy saved before the rename.
- **Statements are freed**: drizzle's expo-sqlite driver never finalizes the
  statement it prepares for each query, which on web eventually runs
  SQLite out of memory. Both clients give drizzle `freeStatements()`
  (`src/db/freeStatements.ts`), which finalizes each one after use.
- **Errors**: the root layout's `ErrorBoundary` (`ErrorScreen.tsx`) offers a
  reload when a screen fails or its code doesn't load (for example, a page
  opened before a release asks for a file the new one doesn't have).
- **1 MB per synchronous call**: on web one call returns at most about
  1 MB (a few thousand transactions), and 58 can't raise it. Reads that
  grow with the history (the outbox, the JSON and CSV exports) go through
  `allPages()` in `src/data/db.ts`, 200 rows per call; anything new that
  can return a whole table should too.
- **Sync**: the device keys are non-extractable WebCrypto keys in
  IndexedDB (raw keys in `localStorage` only in browsers without WebCrypto
  Ed25519/X25519). Safari reads a saved X25519 key back as null, with the
  whole record around it, so that key is stored encrypted under the AES
  one: never put an X25519 `CryptoKey` in IndexedDB. The database and keys
  belong to the origin: on another origin the app starts empty and links
  again. A browser can't scan, so it always shows its own link code, or joins
  with the recovery key ("Use your recovery key"); no
  background task, so it syncs while the page is open.
- **Wide screens**: `useLayout()` (`src/lib/layout.ts`) says which
  navigation applies and how wide the page is. `Screen` pads and caps
  wide pages (`narrow` for settings-style ones) and turns a `sheet` into a
  `Dialog`; `ChoiceSheet` becomes a choice dialog; `Actions` inside a
  dialog move to its footer; `HScroll` rails wrap. The modal routes use
  `transparentModal` on wide screens, so the page they opened from stays
  under the dialog. Hover is a `--hover` tint (`hoverTint()`), and
  keyboard focus is a `:focus-visible` ring injected by `useFocusRing()`.
- **PWA** (install on an iPhone, no 7-day sideload refresh): in Safari open
  https://pernce.vercel.app, Share, "Add to Home Screen". It then runs
  standalone with its own storage, which iOS doesn't expire after a week
  of disuse like Safari tabs. `scripts/pwa.mjs` (run by `build:app` after
  the export) adds the manifest and iOS tags (`public/manifest.webmanifest`,
  icons in `public/`) to `index.html` and writes `sw.js`, which precaches
  the whole export so the app launches offline. A new build installs in
  the background and takes over the next time the app is opened
  (`src/lib/pwa.ts` registers it and asks for persistent storage). The
  home-screen app and Safari don't share data: sign in again in the
  installed app. Production only; the dev server has no `sw.js`.
- **No app lock** (no Face ID in a browser), **no quick actions**; export
  downloads the file; `showAlert()` (`src/lib/alert.ts`) uses the browser's
  dialog because React Native Web's `Alert` does nothing.

## Layout

```
src/app/         screens (Expo Router). (tabs)/ is Home, Accounts,
                 Activity and Insights (budgets.tsx and analytics.tsx, its
                 Budgets and Trends); the rest are stack screens and modals.
src/components/  UI kit (design tokens from core), inputs, charts
                 (react-native-svg), transaction row, lock screen
src/lib/         app-side helpers: useData hook, theme, formatting,
                 app lock, share and document picker, useT
src/i18n/        UI strings: en.ts is the source, fr.ts must match its
                 shape; error translation and locale-aware dates
src/data/        the data layer: plain synchronous functions over Drizzle,
                 with no React Native imports
src/sync/        the sync client (see Sync above), also React
                 Native-free
src/db/          schema.ts, generated migrations.ts, and client.ts (opens
                 expo-sqlite)
drizzle/         SQL migrations generated by drizzle-kit
```

## Data rules

- **Money** is stored as integer minor units in each currency's stored
  decimals (core `currencyDecimals`): 3 for ISO 4217's 3-decimal currencies
  (KWD...), 2 for every other one, XOF and XAF included. ISO's whole-unit
  currencies (JPY, KRW...; core `wholeUnits`) keep 2 in storage: they're
  typed in whole units (`parseAmountInput` rejects a fraction, unless it's
  the untouched amount being edited, `keep`) and shown in whole units, with
  the cents when an amount has some (core `amountDecimals`; converted
  figures are always whole). Nothing typed or converted before is ever
  rounded away. Core `toMinor` / `fromMinor` convert. Reports convert
  currencies in floating point, for display only. The UI converts only at
  the edges: amount fields go through `parseAmountInput`, and display goes
  through `fmtMinor` (stored, exact) or `fmtMajor` (derived) in
  `src/lib/money.ts`. Exchange rates are stored as TEXT.
- **Older amounts**: until 2026.11.2 every currency had 2 decimals, and
  before 2026.11.0 XOF and XAF had none. Migrations 0002 and 0005 convert a
  device's rows; sync payloads and backups are converted on the way in by
  core `fromLegacyMinor`. **It and migration 0005's SQL must give exactly the
  same results**, or devices would disagree (`src/db/isoDecimals.test.ts`
  compares them for every currency). Changing a currency's stored decimals
  again needs a migration, a new backup version and a way for older builds
  to refuse the new sync rows. Never round stored amounts: keep the extra
  digits and change only how they're typed and shown.
  **Don't run an older build on a migrated database**: it would misread it.
- **Exchange rates** come from one place, `getRates()` (`src/data/rates.ts`),
  and every conversion (core `convertAmount`) takes a date. Now and later use
  today's rate, and a manual rate wins. Before today uses the market rate for
  the latest rate date (core `isRateDate`: Mondays, month ends) on or before
  it, or an estimate, which the UI marks. `src/data/rateHistory.ts` downloads
  them into `fx_history`, only for the currencies in use. **Never choose which
  dates to download from the user's data**: the host could learn from them
  when they have transactions. A total leaves out what has no rate at all and
  names it.
- **Net worth over time** comes from what the non-archived accounts held on
  each date (`src/data/reports.ts`). Opening balances count as if they had
  always been there, and archived accounts are left out of the past too, so
  history from before an account was added, or that had one since archived,
  isn't what it was then.
- **Reads** use `useData` (`src/lib/hooks.ts`), which re-runs every
  subscribed read after any write (a global change counter,
  `src/data/changes.ts`). That is a deliberate trade-off, fine at personal
  scale.
- **Balances** are never stored. An account's balance is
  `opening_balance` plus core `balanceDeltas()` summed over its
  non-deleted transactions (`src/data/accounts.ts`).
- **Writes** go through core `resolveTransactionInput`, so the rules and
  error messages are the same everywhere.
- **Sync-ready rows:**
  - UUID keys, generated on the device
  - an `updated_at` holding an HLC string (core `hlc.ts`)
  - a `deleted` tombstone; every read filters `deleted = 0`

## Changing the schema

Edit `src/db/schema.ts`, then:

```bash
pnpm run db:generate   # drizzle-kit generate + inline into src/db/migrations.ts
```

Commit the new `drizzle/*.sql` file, the updated `drizzle/meta/`, and
`src/db/migrations.ts`. The app applies migrations on launch, and the
tests run the same migrations.

## Tests

`pnpm test` runs `src/**/*.test.ts` with Node's test runner. The tests use
the app's own `drizzle-orm/expo-sqlite` driver and migrations on top of
Node's built-in SQLite (`src/data/test-utils.ts`), so there's no device
and no native test dependency. Keep `src/data/` and `src/sync/` free of
React Native and Expo imports so they stay testable this way.

The sync tests (`src/sync/sync.test.ts`) run several "phones", each with
its own database and keychain, against an in-memory stand-in for the
server (`src/sync/test-server.ts`). They use the real Argon2id from
`libsodium-wrappers-sumo` (a dev dependency). CI runs all of this in the
`mobile` job.

## Checking a build without a device

```bash
EXPO_OFFLINE=1 CI=1 pnpm expo export --platform android --platform ios --output-dir /tmp/pernce-export
```
