# Changelog

Pernce uses calendar versioning: `YYYY.MM.PATCH`, tagged `vYYYY.MM.PATCH`.
The web app, `@pernce/core`, and the mobile app share one version and are
released together (`pnpm run version:set <version>` bumps all of them).

Releases 2026.10.0 to 2026.10.4 were made before Pernce was open-sourced,
from a private repository; their notes are kept below, but their tags and
release pages are not public.

## [Unreleased]

### Added

- pernce.com links to the Android APK in the latest release (#102).

### Changed

- **Deploying pernce.com is one guarded command** (#92):
  `deploy:store-app` builds with a cleared cache, checks the build, runs the
  site tests, uploads and checks the live site. It stops if the Google
  client ID or the Android fingerprint is missing (`web/pernce.com.env`), so
  the site can't silently lose Drive backups or Android passkeys.
  `--dry-run` does all but the upload.

### Removed

- **The personal build and its hosting** (#99): the Vercel instance at
  pernce.vercel.app with its own web export (`build:app`), and
  `ios:device:personal`. Every build syncs with https://api.pernce.com
  unless `SYNC_URL` names another server. `SYNC_URL=same-origin` is gone,
  and pernce.com's `/.well-known/webauthn` is written only when
  `PASSKEY_ORIGINS` is set. `pnpm run dev` serves the API only.

## [2026.12.0] - 2026-12-24

Sync is now public and free: https://pernce.com and the apps sync through
https://api.pernce.com, end-to-end encrypted, with no password.

**Before you update:** update every device you sync before editing on any of
them. This version can't exchange full histories with older builds, changes
how some currencies are stored, and **you can't go back to an older version**
(see "currencies follow their ISO 4217 decimals" below). Devices that synced
with an older version have to be linked again; their data stays on them.

**Known limits:** the emails the server sends, and the camera and Face ID
permission prompts, are in English only.

### Added

- **Automatic encrypted backups to iCloud Drive** (iPhone and iPad, every
  build; #35). Turned on from Settings → Backups (or the backup reminder,
  Your data, the Sync screen): after changes, at most once a day, on going
  to the background and in the background task, plus "Back up now". Two
  generations are kept, so a failed write never leaves none. A full
  iCloud, being signed out or iCloud being unreachable is shown with the
  last good backup's time. A fresh install finds the backup and restores
  it with the recovery key before setup, then offers to link sync. While
  backups are on, Pernce's database is left out of the iPhone's own
  backup. The background task is now in the store build too. Needs the
  iCloud container on the App ID (mobile/README.md, "Backups").
- **Automatic encrypted backups to Google Drive** (Android and the web,
  every build; #36), the same backups as iCloud's: two generations in the
  app's hidden Drive folder (`drive.appdata` scope), the same schedule,
  errors and restore. The Backups screen shows the Google account and
  can switch it. A fresh install or a new browser restores from a
  "Restore from Google Drive" button on the welcome screen. On the web,
  signing in is a trip to Google's page and back (the app is cross-origin
  isolated, so no popup), a sign-in lasts an hour, and backups run while
  the app is open. Android's own device backup now always leaves the
  database out (`plugins/withBackupRules.js`). Needs `GOOGLE_WEB_CLIENT_ID`
  and the owner's Google Cloud setup (mobile/README.md, "Backups");
  without it, Android and the web have no automatic backups, as before.
- **Passkey-protected backups** (every build; #37). Backups → "Passkey"
  (or "Also protect with a passkey" when turning backups on) adds a
  passkey for pernce.com; every backup after that, cloud or shared file,
  also opens with it, and a new device signed in to the same iCloud
  Keychain or Google Password Manager restores with "Use a passkey
  instead", no recovery key needed. The key comes from the passkey's
  WebAuthn PRF output alone, with no server; the device keeps only a
  public key, so automatic backups never ask for Face ID. The recovery key
  stays mandatory. Needs iOS 18, Android 14 or a browser with WebAuthn
  PRF; elsewhere the passkey options are hidden. pernce.com now serves
  `/.well-known/apple-app-site-association`, `assetlinks.json` (once
  `ANDROID_CERT_SHA256` is set) and `webauthn` (so the personal app on
  pernce.vercel.app can use the same passkeys); owner's steps in
  mobile/README.md, "Backups". The backup format gains the `passkey` method
  and a `recovery` field in the content (still version 1: no release has
  written backups yet).
- **iPhone builds signed with a free Apple ID work again**:
  `pnpm run ios:device` sets `IOS_FREE_TEAM=1`, which leaves out the iCloud,
  push and associated-domain entitlements a free team can't sign. Those
  builds have no iCloud backups, passkeys or silent push; sync and exported
  backups still work. `IOS_FREE_TEAM=0` keeps them, for a paid team. The
  script also checks the built app's libraries fit together before it
  installs (`mobile/scripts/check-ios-symbols.sh`).

- **Sync in French**: its screens, errors and unlock prompts, which were in
  English only. The emails the server sends still are.

### Changed

- **License: AGPL-3.0-only.** Pernce moves from Apache-2.0 to the GNU
  Affero General Public License v3.0 only, for every package. Source files
  carry an SPDX header, the app links to its source code under Settings,
  and contributions are signed off under the Developer Certificate of
  Origin (`CONTRIBUTING.md`). Releases up to 2026.11.x stay available
  under Apache-2.0.
- **Sync v2: linked devices and a relay server.** No password: a device
  joins by scanning a code from one that already syncs (either direction),
  confirms which account it joins, and gets the history from a handoff.
  Each device has its own keys; the account's device list is signed;
  logging a device out renews the keys (also monthly); recovery uses the
  email and the recovery key; start over erases the relay copy. The server
  keeps sealed batches of changes for 30 days, never every record.
  **Breaking:** the server drops the v1 sync
  tables (migrations 0005, 0006, 0007); devices forget their v1 sync state on
  upgrade and queue every local row for the account they link to. Follow
  docs/sync-v2-plan.md, section 8, before deploying. Emailed codes allow
  10 guesses per email a day, however many codes are sent. A device whose
  clock runs ahead no longer makes the next key rotation fail, or stop
  later devices in "Sync is paused".
- **Sync integrity: a state digest across devices** (#40). Each device
  keeps an LtHash digest of the synced data the relay has carried, signs
  it with the relay position in its head report, and compares it with the
  other devices' on every sync; a device that holds different data at the
  same position re-syncs from another device, and rows only it had are
  sent again. Each key renewal commits to that digest too, so a server
  that drops one device's change across a renewal, or adds one under an
  old key afterwards, stops sync in "Sync is paused". Handoff snapshots
  carry the digest's state. **Breaking:** head reports, key transitions
  and snapshots are new formats (`pernce-head-v2`, `pernce-rotate-v2`,
  `pernce-snapshot-v2`); server migration 0008 erases every sync account
  (devices get "link again"; their local data stays), and the mobile app
  adds the `sync_stream_state` table (migration 0007).
- pernce.com describes sync as live and free (#39): the landing page's
  privacy band says how linking, the 30-day relay and backups work, and
  the privacy notice names the sync relay (Cloudflare, what it keeps and
  for how long), the email sender (Zoho Mail) and automatic backups to the
  user's own iCloud Drive or Google Drive.

### Removed

- Sync v1 (password, Argon2id, refresh tokens) and `react-native-libsodium`.

### Fixed

- **Android app crashing on open** in release builds made with the background
  sync task: the build removed the constructor of WorkManager's database
  class. A build rule keeps it now (`mobile/plugins/withRoomKeepRule.js`).
- Phones couldn't scan the link code off a computer screen: it was too small.
  It's now about twice the size, with fewer, larger squares.
- The backup reminder said "iCloud Drive" on Android and the web, where
  backups go to Google Drive.
- Sync server: emails couldn't be sent from Cloudflare Workers, which don't
  allow the mailer's TLS connection by IP address. It now connects by name.
- **Large histories can be sent to a new device** (#87). Above about 25,000
  transactions the copy was too big to send: the new device waited forever,
  and the one answering stopped uploading its own changes. The copy is now
  compressed (30,000 transactions take about 3 MB), and a device that can't
  answer keeps syncing and says why. **Update every linked device:** older
  builds and this one can't read each other's copies.
- **A second browser can join sync without a phone** (#77): "Use your
  recovery key" on the Sync page and under the link code adds it with an
  email code and the recovery key, and keeps your other devices linked.
  History older than the server's 30 days used to never arrive this way, with
  "Some changes from another device are missing". It now comes from another
  device the next time Pernce is open there, and Sync says so until it does.
- **Sync stopping after a month away** ("This device was away too long") on a
  device that was closed right after its last change, with nothing missed.
- **The web app not opening in browsers without private file storage**
  (OPFS), which probably includes Safari's private windows (#80): it
  stopped at "Couldn't open the local database". It only needs the
  browser's IndexedDB now. If that can't be opened either, the message says
  what to try.
- **Sync keys that couldn't be renewed** (#81): when no device had opened
  Pernce for 35 days, renewing failed with the same "more than 35 days old"
  error, and only recovering the account got sync going again. "Renew now"
  works again, and the web app renews them by itself.
- **Safari losing its sync link on every reload** ("This device's sync keys
  are gone"): Safari doesn't keep one kind of key it says it saved, so the
  web app now stores that key encrypted. A Safari that lost its link needs
  linking once more; other browsers stay linked.
- **Sync stuck on "Some changes from another device are missing"** after a
  device sent more than one batch in a run, as a first sync of a longer
  history does: it took its own earlier batches for a gap. Devices already
  stuck carry on after the update, with nothing to link again.
- **iPhone app crashing on open** ("Symbol not found" in ExpoCamera):
  expo-camera's precompiled library needed a newer expo-modules-core than
  the one installed. Expo is now 58.1 and React Native 0.88.2, with every
  Expo package at its matching version. On the web, expo-sqlite now times
  synchronous calls by the clock itself, so our patch for that is gone.

### Added (backups)

- **Encrypted backup files** (Settings → Your data → Back up now /
  Restore encrypted backup, every build): everything in one `.pernce` file
  that only the recovery key opens (the same key as sync recovery; a device
  without sync makes one the first time). Compressed, then chunked
  XChaCha20-Poly1305, so a cut or rearranged file is refused. Continue on
  the recovery key screen stays disabled until the key is saved (a
  `pernce-recovery-key.txt` download on the web), and a new key is kept
  only then.

### Added

- A landing page at https://pernce.com/ (plain HTML, CSS and a little
  JavaScript in `web/site/`; design frames S01, S01a and S02), with real app
  screenshots, a features section (tabs and accordion), the privacy and
  open-source sections, and "Coming soon" store badges.
- Playwright tests for the site (`pnpm run test:site`, in CI): the landing
  page, layout at four widths, keyboard and ARIA, the routing table, the app
  at `/app/` (data kept, offline) and the upgrade from the old root-level
  install.
- A notification bell on every tab, and in the web sidebar and rail. On the
  web it warns when the browser isn't saving your changes, offers a backup
  export, and clears once a save works.
- A reminder to back up, in the notification bell, when your data is only on
  this device: after 30 days without an export, if something changed and
  there are at least 10 transactions. "Not now" hides it for 7 days. Your
  data shows when the last export was started, and the web app says that
  browsers can delete site data.
- `WEB_BASE_URL` for the web export (the path it is served under), and a
  base path argument for `mobile/scripts/pwa.mjs`.

### Changed

- `docs/roadmap.md` says what's frozen: paid sync, sync v2, the public API
  Worker and store releases. Fixes continue, and so does sync in the
  personal build. The other docs are brought up to date.
- The app's logo is now the brand mark (the icon's P and coins) everywhere it
  shows: onboarding, the lock screen, and the web sidebar and rail. It used
  to be a green tile with a plain letter P.
- **The store web app moved from https://pernce.com/ to
  https://pernce.com/app/.** Old links such as `pernce.com/settings` redirect
  (301) to `/app/settings`. Installed home-screen copies keep working: the
  landing page sends an installed app straight to `/app/`, and a retiring
  service worker at `/sw.js` clears the old root-scoped caches on the first
  visit. Data stays in the browser (same origin). The personal instance
  (pernce.vercel.app) is unchanged.
- pernce.com has no analytics. Cloudflare Web Analytics, which added its
  script to every page, is off, and the pages keep it out if it's turned
  back on. A new privacy notice at https://pernce.com/privacy covers this,
  hosting and exchange rates.
- pernce.com: GitHub sits beside Open the app in the header, as designed.
- `web/wrangler.app.jsonc` now has a small Worker script in front of the
  assets (`web/cloudflare/site-worker.ts`); missing files under `/app` are a
  plain 404 instead of `index.html` (fixes the known difference noted in
  `docs/web-deployment.md`).

- **Breaking: currencies follow their ISO 4217 decimals, and nothing is
  rounded. Update every device before editing on any of them.**
  - BHD, IQD, JOD, KWD, LYD, OMR and TND have 3 decimals. Each device
    converts its own data once, multiplying by 10, so nothing is lost. If an
    amount is too large to convert exactly, the update stops and changes
    nothing.
  - BIF, CLP, DJF, GNF, ISK, JPY, KMF, KRW, PYG, RWF, UGX, VND, VUV and XPF
    are typed and shown in whole units ("¥1,500"), but their stored cents
    stay. An amount that has cents (typed before, or converted from another
    currency) still shows them ("¥100.55"), and editing it keeps them if you
    don't change the amount. A decimal point typed into a new amount is now
    an error. Before, it was dropped as you typed, so 100.55 became 10,055.
    Totals converted into these currencies show whole units, and so does a
    budget's spending once spending in another currency is converted into it.
    Editing a received amount worked out from a rate drops the cents you
    didn't type, rather than refusing them.
  - All others keep 2 decimals, XOF and XAF included.
  - **Don't go back to an older version: it would show KWD 1.234 as 12.34.**
    To read old data, import a backup made before the update into an older
    version with an empty database and sync off.
  - Sync: older versions refuse rows in the 3-decimal currencies rather than
    misread them, and get them once they're updated. Their own edits are
    converted on the way in.
  - Backups are now version 3, which older versions refuse. Versions 1 and 2
    still import, converted.
  - For `@pernce/core`: `fromLegacyMinor()` replaces `legacyMinorFactor()`,
    `roundMoney()` is gone (transfers round to the currency's stored
    decimals), `wholeUnits()` and `amountDecimals()` say how to show an
    amount, `parseAmountInput()` takes `keep`, and `minorToDecimal()` and
    `decimalToMinor()` convert exactly. `formatMoney()` and
    `formatMoneyWithCode()` now use the same decimals as `formatAmount()`:
    none for whole-unit currencies unless there are cents ("¥1,500"), 3 for
    the 3-decimal ones. `dropShownFraction()` is new.

### Fixed

- On phones, closing the share sheet without saving the backup counted as an
  export and hid the backup reminder for 30 days. The app now asks "Did you
  save the backup?" when the sheet closes, and only "Yes" counts (artboard
  M05k, M25c). On the web a download still counts at once.
- A budget whose known spending was past 70% showed "Can't tell" when some
  spending had no exchange rate. More spending can only add to it, so it now
  says "Near limit · up to $45 left", and Home shows "77%+".
- The backup reminder could wait for the next change to appear once it was
  due; it's now checked every hour and on coming back to the app. It no
  longer reads the transactions after every change while the last export is
  recent, and the currencies in use are found from the accounts.
- Reports over long histories read their grouped rows a page at a time from
  the last day read, instead of from an offset that made the database
  rebuild every earlier page.
- **Past amounts were converted at today's exchange rates**, so history
  changed whenever rates did, and net worth never showed what a currency had
  gained or lost. Anything dated before today now uses the market rate from
  then (the latest Monday or month end), in every chart, total, budget and
  transaction. Past months will show different numbers. Your balances and
  today's total don't change.
  - Net worth over time is worked out from what each account held, so it
    includes currency movements and what transfers cost. So does Home's
    change this month, which used to be money in less money out.
  - The app downloads past rates in the background (about 0.6 MB, back to
    March 2024) if you use more than one currency. The dates are the same
    for everyone, so they say nothing about your transactions. Until a rate
    arrives, or before March 2024, the nearest one is used and marked as an
    estimate.
  - A manual rate applies from today; the past uses market rates. The net
    worth chart says so, because it can jump.
  - For `@pernce/core`: `convertAmount()` replaces `toBaseCurrency()` and
    needs a date, report rows carry one, rates come from a `RateSource`
    (`fixedRates()` makes one from a map), and `netWorthTrend()` is gone.
- Typing a date that can't exist (2026-13-45) into a transaction crashed
  the screen.
- **A currency with no exchange rate was counted as if it were US dollars**
  (with no rate, 1,000,000 NGN counted as $1,000,000). It's now left out of
  totals, with a note naming it and a link to set a rate. If nothing can be
  converted the total is "unavailable", not zero. Percentages, budget
  statuses and other figures it could change are hidden; a budget already
  over still says so. For `@pernce/core`, a conversion can now be null,
  and the report functions return what they leave out (`missing`).
- **Sync: changes from another device that couldn't be applied were skipped
  for good.** They're now kept and tried again. After this update each
  device downloads everything once more, to recover skipped changes the
  server still has.
- Sync: a change too large to upload was reported once and then forgotten.
  It's now tried on every sync, and reported until it fits. New notes are
  limited to 2,000 characters; longer ones you already have are kept.
- Mobile tooling: fixed versions of `node-forge`, `glob` and `minimatch`
  (none is in the app), and CI now audits the mobile dependencies too.
- Tooling: `cross-spawn` 7.1.2 for GHSA-ghv9-86vm-4v8m (command injection
  on Windows), used only by build tools (ESLint, the Expo CLI). It isn't
  bundled into the app, and the server doesn't use it.
- **Web: the app could corrupt its database after being reopened.** Saved
  data was loaded with the wrong sizes (an expo-sqlite bug), so once the
  database grew, SQLite failed with "Out of bounds memory access", which
  stopped sync, and the saved copy could be cut short.
- Web: saved data is checked before it's replaced and when the app opens.
  A damaged copy is never opened or overwritten, including one from an
  older version; the app offers to start fresh, keeping that copy, or to
  download it. If the check itself fails, the data isn't called damaged.
- Web: a save counts only once the browser has committed it, and a lost
  storage connection is reopened. A storage change that fails part way is
  undone, so moving an old database can't delete its only copy.
- Web: "Delete local data" also deletes the copy saved under the app's old
  name.
- Sync server: any token replaced by a retry ends the session if it's
  presented, however many retries followed (migration 0004). Production
  builds fail if a migration isn't applied.
- Database queries are freed after use, on phones too. On the web, a tab
  left open long enough could run out of memory.
- Sync can run again after a failure that couldn't be recorded; before, it
  stayed stuck until the app was reopened.
- A screen that fails, or on the web doesn't load, shows an error with
  Reload (Try again on phones) instead of a blank page.

## [2026.11.2] - 2026-11-22

### Added

- A signed Android APK is attached to each GitHub Release, built by EAS
  (the EAS project is now linked in `mobile/app.json`).
- `docs/built-with-claude-code.md`: how Pernce was built with Claude Code,
  linked from the README; README badges for CI, license and release.

### Fixed

- https://pernce.com failed on every visit after the first ("Response served
  by service worker has redirections" in Safari): Cloudflare redirected
  `/index.html` to `/`, and the service worker serves its cached
  `/index.html` for every page load. It's now served as is (`html_handling:
  "none"` in `web/wrangler.app.jsonc`), with a test that keeps it that way.
  Browsers that hit the broken version once need their site data for
  pernce.com cleared.

### Changed

- CI and Release use `pnpm/action-setup` v6, which runs on Node 24 (v4
  targeted the deprecated Node 20).

## [2026.11.1] - 2026-11-22

The first public release. The offline store web app is live at
<https://pernce.com>. No changes to the app's behaviour, data or sync
protocol.

### Added

- Screenshots and a social preview image (`docs/screenshots/`), made from
  synthetic demo data: `docs/demo/pernce-demo-backup.json`, generated by
  `mobile/scripts/make-demo-backup.ts` through the app's own data layer, and
  checked by a test that imports it.
- `docs/sync.md`: the current end-to-end encrypted sync design (keys, sessions,
  password reset and recovery, merging, limits), with what it does and doesn't
  protect against.
- `docs/development.md`, `docs/deployment.md` and a release process section
  in `CONTRIBUTING.md`.
- Core tests split into one file per module, with new CSV and money edge
  cases (17 tests to 31).

### Changed

- The README is rewritten for people new to the project: what it is, how to
  try it, why it exists, and how it's built. Build and deployment details
  moved to the docs above.
- `docs/mobile-scope.md` is marked as the historical planning document;
  docs no longer describe Next.js-era behaviour.
- `mobile/src/components/ui.tsx` is split into `ui/` modules with the same
  exports.

### Removed

- Unused login rate-limit helpers left over from the Next.js server.

## [2026.11.0] - 2026-11-19

### Added

- Pernce is open source under the Apache License 2.0 (`LICENSE`, `NOTICE`),
  with a contributing guide, a code of conduct, a security policy (private
  reports through GitHub), a trademark note on the Pernce name and icon, and
  issue and PR templates. Every package declares `Apache-2.0`, and the
  published `@kofiad/pernce-core` tarball now includes `LICENSE` and
  `NOTICE`.
- Every active ISO 4217 currency (about 150, ZAR included) can be used for
  accounts and as the base currency. The currency picker is searchable by
  code or name, with the original set and ZAR pinned on top; names not in
  the app's catalogue come from the phone's own language data. Amounts keep
  two decimals in every currency. The server starts tracking the new
  currencies' rates on its next daily cron run.
- The account form warns when the chosen currency has no exchange rate, a
  rate more than a week old, or a rate that is often unreliable (e.g. VES,
  SYP), with a link to set your own rate.
- Public web app and API on Cloudflare (built, not deployed): the store
  (offline-only) web build is exported into `web/public-store/`
  (`pnpm run build:store-app`) and served as Workers static assets at
  pernce.com (`web/wrangler.app.jsonc`, with the SPA fallback and the
  cross-origin isolation headers); the same server also runs as a Cloudflare
  Worker with D1, Cron Triggers and CORS for the app's origin
  (`web/wrangler.jsonc`, `pnpm run dev:worker`, `pnpm run build:worker`) for
  api.pernce.com once sync goes public.
- Web exports now rename Expo's `assets/node_modules/...` folders to
  `assets/vendor/...`: hosts skip directories named `node_modules`, so the
  fonts and package images would have been missing from the deployed app.
- Tests: HTTP tests of every server route, CORS, cron auth and the app
  shell (`pnpm run test:web`), and the sync checks also run on a local
  Cloudflare D1 (`pnpm run db:verify:d1`). CI runs both, the Worker's
  dry-run build, and both web exports.

### Fixed

- Bulgarian lev (BGN, now the euro) and Netherlands Antillean guilder (ANG,
  now XCG) are replaced in the currency list; the server's daily rate run
  now removes currencies that are no longer listed.
- After an update that changes the supported currencies, sync pulls all
  records again once, so changes skipped by an older build (e.g. a ZAR
  account) are applied.

### Changed

- **Breaking for phone installs: the app's native ID is now
  `com.pernce.app`** (was `com.kofiad.perance`). Phones treat it as a new
  app, so the update installs next to the old one instead of over it. Move
  your data once: in the old app, Settings → Your data → Export backup; in
  the new one, set up your profile, then Import JSON backup (or, with sync,
  sign in and let it pull). Then delete the old app. To keep upgrading an
  old copy in place, build it with `APP_ID=com.kofiad.perance`.
- Forks can build under their own identity without editing `app.json`:
  `APP_ID`, `EAS_OWNER` and `EAS_PROJECT_ID` (shell or `mobile/.env.local`,
  see `mobile/.env.example`) override the bundle ID and package, the Expo
  owner and the EAS project, and a malformed value stops the build.
- Sync builds no longer default to the maintainer's server on phones. Set
  `SYNC_URL` for a build (in the shell or `mobile/.env.local`, see
  `mobile/.env.example`); without it, the sign-in screen asks for the sync
  server's address. The web build still syncs with the origin that serves
  it, phones already signed in keep their server, and a `SYNC_URL` that
  isn't an `http(s)` address now stops the build.
- New colours: Pernce's brand colour is now emerald, used on the app icon,
  the add button, the active tab and charts, with a refreshed set of
  neutrals and category colours. Your accounts, categories and budgets
  keep their colour choices (they now show in the new shades); custom
  colours are unchanged. The design guide (`docs/design/pernce_design.md`)
  is rewritten around the app itself.
- Development: the server (`web/`) no longer uses Next.js. It is one Hono
  app that runs on Node (the personal Vercel instance, now with Vercel's
  zero-config Hono support) and on Cloudflare Workers, with the same API
  (routes, status codes, auth). `pnpm run dev` starts a Node server that
  also serves `web/public/`. `WEB_APP_ORIGINS` is now `ALLOWED_ORIGINS` (the
  old name still works), trailing-slash API paths no longer redirect, and
  without `SMTP_USER`/`SMTP_PASSWORD` only `NODE_ENV=development` (what
  `pnpm run dev` sets) prints sign-up codes; every other run answers 503.
  See `docs/web-deployment.md` ("Vercel redeploy notes") for the one-time
  checks after the first deploy.
- **Breaking: the project is renamed from Perance to Pernce** (GitHub issue
  #22), everywhere: UI text, packages (`@perance/*` is now `@pernce/*`), the
  published core package (`@kofiad/perance-core` is now
  `@kofiad/pernce-core`), the mobile database file, design docs and web
  internals. Consequences:
  - The phone app upgrades in place and keeps its local data. Its native
    ID (iOS bundle ID, Android package `com.kofiad.perance`) and its
    database file (`perance.db`, used whenever it exists; fresh installs
    use `pernce.db`) deliberately keep the old spelling, because changing
    them would make a second, empty app; neither is ever shown. Scheme and
    EAS slug are `pernce`. Backups from before the rename
    (`perance-mobile-backup`) still import, and the web app copies its saved
    data from the old storage name on first load.
  - The sync key-derivation labels changed, so existing sync accounts can't
    be used any more and the server's sync tables must be emptied. After
    upgrading, a device that was signed in shows as signed out (local data
    stays); register sync again.
  - Follow the owner upgrade procedure in `docs/web-deployment.md`
    ("Upgrading to the Pernce rename"), with a backup export as a precaution.
  - Install the core library as `@kofiad/pernce-core`; the old name gets no
    further releases.
  - EAS: run `eas init` once in `mobile/` to create the new project and set
    `extra.eas.projectId` (the old one was removed from `app.json`).
- XOF and XAF amounts have two decimals (e.g. XOF 1,500.50), like every
  other currency. Updating converts each device's existing amounts once;
  sync payloads and JSON backups from older builds are read as whole francs
  and converted too. Backups now say version 2. Update every device:
  an older build reads synced CFA amounts 100× too high.
- Development: the repo uses pnpm instead of npm (root workspace for
  `core/` and `web/`, a separate pnpm project for `mobile/`). CI, the
  Vercel build and the release workflow install with pnpm; overrides and
  install-script approvals moved to `pnpm-workspace.yaml`. Mobile now links
  core with `link:../core`, so core edits show up without a reinstall.
- The app is now called Pernce wherever you see its name (app name,
  screens, sync emails, export file names). Bundle ID, storage, backup
  format and sync are unchanged, so existing installs and backups carry on
  (the full rename is #22).
- Web: the database is now SQLite (Turso/libSQL) instead of Postgres, so
  the same code can later run on Cloudflare D1. Money is stored as integer
  minor units in each currency's precision, and writes that must be
  all-or-nothing use batches instead of transactions. Amounts with more
  decimal places than their currency has (e.g. 12.5 XOF) are now rejected.
  The old Postgres migrations are replaced by a fresh baseline; JSON
  backups from the Postgres version still restore.
- Web: the Next.js pages, the web login and the server-side money tables
  are gone. `web/` is now the server only (sync API, `/api/fx`, crons), and
  its other paths serve the web app: the mobile app's web build
  (personal variant), with the same data as the phone and every mobile
  feature.
- Mobile: a personal build (`APP_VARIANT=personal`, `npm run
  ios:device:personal`) brings sync back, against the owner's server. The
  store build stays offline-only and leaves sync's native modules out of
  the binary.
- Web: one Vercel project and one URL. The server's build also builds the
  web app and serves it from <https://pernce.vercel.app> (deep links
  included), so the app syncs with its own origin and production needs no
  CORS (`WEB_APP_ORIGINS` is now only for the app's dev server). The
  separate `pernce-app` project and <https://pernce-app.vercel.app> are
  retired; data in a browser there doesn't move over, so sign in to sync
  again on the new address.
- Mobile: Expo SDK 58 (React Native 0.88, React 19.3). The web app is
  pinned to single-page output (`web.output: "single"`; 58 defaults to
  server output). The expo-sqlite 57 patch for truncated web results is
  gone. The iOS device script builds with Expo's precompiled modules again.
  `expo-build-properties` is gone: its only setting, iOS scene support, is
  built in from 58.
- Mobile, web: large histories no longer hit expo-sqlite's 1 MB cap on a
  synchronous web call. The upload queue and the JSON and CSV exports read
  200 rows at a time, and the Sync screen counts pending changes instead of
  loading them.

### Fixed

- Mobile: the on-screen keyboard no longer covers the field you're typing
  in, on full screens, sheets and dialogs (iOS, Android and the web app).
- Web: in Safari the app froze on load and sync stopped ("Couldn't sync —
  Failed to run the query 'begin'"), so changes from other devices never
  arrived. Safari deadlocked writes to the database in the browser's file
  storage (OPFS). The database now runs in memory and is saved to
  IndexedDB shortly after each change (300 ms; when the page is hidden, at
  once). The first start moves an existing web database over and removes
  the old copy; if that copy was left mid-write, the app starts empty and
  you sign in to sync again. If the old copy is still open in another
  window (e.g. one that froze), the app says so: quit the browser and
  open Pernce again.
- Web: one tab at a time. A second Pernce tab says it's open elsewhere and
  takes over when the first one closes.
- Mobile, web: "Sync operation timeout" on web. expo-sqlite gave each
  synchronous call about 16 ms before giving up, which SDK 58 hit during
  onboarding and sign-in; it now waits up to 10 seconds, and after a
  timeout the app fails at once ("The database stopped responding. Reload
  the page.") instead of freezing for each call that follows.
- Mobile, web: sync errors show their real cause instead of only the
  outer message, and Settings shows "Couldn't sync" (red) while syncing
  fails instead of the last good sync time; the Sync screen says since
  when and how many times. A sync that failed half way through saving
  downloaded changes no longer blocks every later one.
- Web: the Vercel build no longer warns that `@perance/core` has no
  modules directory and installs everything a second time.
- Mobile, iOS: the personal build compiles on React Native 0.88 with a fix
  for `react-native-libsodium`, which still used the removed
  `RCTCxxBridge` (upstream PR #109).
- Mobile: transactions, accounts, categories and budgets created in the
  same millisecond list in the same order on every device (ties are
  broken by id).
- Mobile: the store build no longer thinks it has sync. Expo turns a null
  in the app config's `extra` into `{}`, which read as a sync server, so
  the store build offered "Sign in to sync" without the code to back it.
  Whether sync is on now comes from the build variant.
- Mobile: switching `APP_VARIANT` or `SYNC_URL` between builds no longer
  reuses the other variant's app config from Metro's cache.

## [2026.10.4] - 2026-10-02

A mobile-only release: French, an appearance setting, and a new tab bar
with Budgets and Trends together under Insights. No web or core changes.

### Packages

| Package | Where | Artifact |
|---|---|---|
| `@perance/web` | `web/` | Not deployed (Vercel and Neon taken down 2026-10-02, see `docs/web-deployment.md`); no changes |
| `@perance/core` | `core/` | Published to GitHub Packages as `@kofiad/perance-core@2026.10.4` (no code changes), tarball attached to this release |
| `@perance/mobile` | `mobile/` | Android APK (EAS `production` build) and iOS simulator build (EAS `preview`) attached to this release |

### Added

- Mobile: Settings → Appearance picks System, Light or Dark for the app.
- Mobile: Settings → Language switches the app between English and
  French. It follows the phone's language until you pick one, and a
  first run in French names the default categories in French.
- Mobile: Trends on a one-month span charts this month day by day: running
  totals of income and spending, and net worth per day. Longer spans chart
  per month. Dragging along a chart shows each point's values, with a
  haptic tick per point (`expo-haptics`).

### Changed

- Mobile: the tab bar is a floating dock (`tab-dock` in
  `docs/design/perance_design.md`) with four tabs: Home, Accounts,
  Activity and Insights. Insights holds Budgets and Trends (formerly
  Analytics) under one header and reopens whichever was open last.
- Mobile: the add button lives in the dock and opens Quick add from every
  tab, replacing the floating add button on Home, Activity and Budgets.
  With no accounts yet it opens the new-account form instead.

## [2026.10.3] - 2026-10-02

The offline mobile app, redesigned, for people to use and test. Sync is
not in this release: it will be an optional paid add-on, offered once
people want it, since it comes with server hosting costs.

### Packages

| Package | Where | Artifact |
|---|---|---|
| `@perance/web` | `web/` | Deployed to Vercel from `main`; new app icon, no other changes |
| `@perance/core` | `core/` | Published to GitHub Packages as `@kofiad/perance-core@2026.10.3`, tarball attached to this release |
| `@perance/mobile` | `mobile/` | Android APK (EAS `production` build) and iOS simulator build (EAS `preview`) attached to this release |

### Added

- Mobile: a "Quick add" home-screen shortcut, and Face ID for the app lock.
- Mobile: account pages chart the balance over six months, and Activity
  and Analytics total the selected period's income and spending in the
  base currency, transfer fees included.
- CI: a `mobile` job runs the app's typecheck, lint and tests.

### Changed

- Mobile: every screen follows the redesigned artboard
  (`docs/design/perance-artboard.html`, M01–M32), in dark and light: the
  app now follows the system appearance (`expo-system-ui` on Android).
  Quick add has its own keypad, the transfer form shows the exchange rate
  it implies, and destructive actions confirm in the artboard's alert.
- Mobile: app lock has a "Lock after" setting (immediately, 1 or 5
  minutes; 1 minute by default).
- Mobile: onboarding is offline-only (name, base currency, app lock), and
  Settings has no Sync group. The sync client written for phase 4
  (`mobile/src/sync/`) is kept and tested but not wired into the app, and
  its native modules (`react-native-libsodium`, `expo-secure-store`,
  `expo-background-task`, `expo-task-manager`) are no longer installed.
  `mobile/README.md` ("Sync") says how to bring it back.
- Mobile: categories are no longer reordered from their list; the
  artboard's Categories screen has no reorder control.
- Mobile: the app needs its own development build
  (`npx expo run:android|ios`) instead of Expo Go, for the home-screen
  shortcut (`expo-quick-actions`).
- Web: the app icon is the new SVG mark from `docs/design/icons/`.

### Fixed

- Mobile: the iOS app no longer crashes at launch on iOS 27 when built
  with Xcode 27. It now uses the UIScene life cycle, via
  `expo-build-properties` `ios.enableSceneSupport` (drop it on SDK 58,
  where it's the default).

## [2026.10.2] - 2026-10-01

A mobile-only release: a production Android APK, built on the animation
libraries Expo SDK 57 supports. No web or core changes.

### Packages

| Package | Where | Artifact |
|---|---|---|
| `@perance/web` | `web/` | Deployed to Vercel from `main`; no changes |
| `@perance/core` | `core/` | Published to GitHub Packages as `@kofiad/perance-core@2026.10.2` (no code changes), tarball attached to this release |
| `@perance/mobile` | `mobile/` | Android APK (EAS `production` build) and iOS simulator build (EAS `preview`) attached to this release |

### Fixed

- Mobile: `react-native-reanimated` and `react-native-worklets` are pinned
  to the versions Expo SDK 57 supports (4.5 and 0.10). 2026.10.1 was
  built with reanimated 4.7 and worklets 0.13, outside that range.

### Changed

- The Android APK attached to each release is now a `production` EAS
  build (new `production-apk` profile) with an auto-incremented
  versionCode, instead of a `preview` build. The iOS simulator build is
  unchanged.

## [2026.10.1] - 2026-10-01

The mobile app now works fully offline, and the web app hosts its
end-to-end encrypted sync server. Upgrade promptly: this release patches a
critical Next.js RCE.

### Packages

| Package | Where | Artifact |
|---|---|---|
| `@perance/web` | `web/` | Deployed to Vercel from `main`; run `npm run db:migrate` |
| `@perance/core` | `core/` | Published to GitHub Packages as `@kofiad/perance-core@2026.10.1`, tarball attached to this release |
| `@perance/mobile` | `mobile/` | Android APK and iOS simulator build attached to this release (EAS `preview` profile) |

### Added

- **Mobile sync server (phase 3).** An end-to-end encrypted record store
  in the web app for the mobile app to sync through. The server never sees
  plaintext.
  - Self-serve sign-up with an emailed code (Gmail SMTP), sign-in with an
    Argon2-derived auth key, rotating refresh tokens with replay
    detection, password reset, wrapped-key storage and account deletion.
  - `push`/`pull` with last-writer-wins by HLC and a per-user cursor.
  - Abuse limits: rate limits, a per-user storage quota, a user cap.
  - Public `GET /api/fx`, plus a daily cleanup cron.
  - New tables only (`sync_users`, `sync_records`, `sync_sessions`,
    `email_tokens`); the web app's own tables are unchanged. Run
    `npm run db:migrate`.
- **Mobile app phase 2: offline-only.** Everything works on the phone with
  no account and no network.
  - Local SQLite ledger (Drizzle, bundled migrations) with sync-ready rows.
  - Onboarding, accounts, activity with filters, quick add, and
    cross-currency transfers with fees.
  - Budgets with an FX-estimate flag, editable per-user categories,
    analytics, and settings.
  - Direct FX fetch with manual overrides.
  - JSON and CSV import/export, including importing a web backup.
  - App lock.
- **`@perance/core`:**
  - amount-input helpers for each currency's precision, and `formatAmount`
  - a hybrid logical clock
  - FX API URLs and parsing, shared with the web cron
  - the artboard icon set, shared with the web app
  - a `round` option on `resolveTransactionInput`
  - the sync wire protocol (`sync.ts`): record and response types, limits,
    KDF defaults, HLC validation

### Security

- Next.js 16.3.5 → 16.3.8 (and `eslint-config-next`) for
  GHSA-vcvr-r3jv-pc5j, a critical RCE in `next/og` `ImageResponse`, which
  `web/src/app/icon.tsx` uses. Also clears a high-severity
  `brace-expansion` advisory and moderate `esbuild` dev-server advisories
  (dev tooling now resolves esbuild 0.28.2). `npm audit`: 0 findings.

### Changed

- Warning-free builds: npm `allowScripts` approvals for esbuild,
  unrs-resolver and fsevents; Vercel installs production dependencies
  only; release workflow on Node 24 actions, pinned to `ubuntu-24.04`.

## [2026.10.0] - 2026-09-30

First tagged release, and the first with a mobile app on the way.

### Packages

| Package | Where | Artifact |
|---|---|---|
| `@perance/web` | `web/` | Deployed to Vercel from `main` |
| `@perance/core` | `core/` | Published to GitHub Packages as `@kofiad/perance-core@2026.10.0`, tarball attached to this release |
| `@perance/mobile` | `mobile/` | Android APK and iOS simulator build attached to this release (EAS `preview` profile) |

### Added

- **Mobile app (preview).** An Expo SDK 57 app for iOS and Android in
  `mobile/`, built on the shared core. This release is a scaffold that
  runs real core code on device; the offline ledger, sync, and store
  builds follow the plan in `docs/mobile-scope.md`.
- **`@perance/core`.** Framework-free money logic shared by web and
  mobile: currencies and FX conversion, per-currency minor units
  (XOF/XAF have no decimals), formatting, CSV, default categories,
  transaction validation, balance deltas, report math, and design tokens.
  Covered by `npm test`.
- Cross-currency transfers with amount received / rate and fees.
- Expense categories split into essential vs discretionary, plus
  reworked income categories and seed data.
- Budgets improvements and stricter session checks on every page.
- Transaction currency validation and rate-limited login.
- JSON backup and CSV export/import, change-password in Settings,
  cash-flow runway, and new account accent colors.
- Multi-user accounts with scrypt-hashed passwords and signed sessions.

### Changed

- **Repo layout.** The repo is now organised by app: `web/` (Next.js),
  `core/` (shared library), `mobile/` (Expo), with design references under
  `docs/design/`. Root `npm run …` scripts still work and forward to
  `web/`. On Vercel, set the project's Root Directory to `web`.
- Postgres connection pooling tuned for serverless.

[Unreleased]: https://github.com/kofiad/pernce/commits/main
