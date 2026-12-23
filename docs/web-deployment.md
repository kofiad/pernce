# Web deployment status and Cloudflare plan

_Last updated: 2026-12-12. [roadmap.md](roadmap.md) says what's planned,
including the public API Worker._

## Current status

- **Personal instance, live: Vercel Hobby + Turso** at
  <https://pernce.vercel.app>: one project, `pernce`, serving the API and the
  personal web app (built with `SYNC_URL=same-origin`, so it syncs there).
  It stays for now; whether it moves to the API Worker is an open owner
  decision (checklist, step 14). The server is one Hono app
  (`web/src/node-app.ts`, bundled into `web/server.mjs`), and the project's
  `vercel.json` says `"framework": "hono"`. **The owner checks each deploy
  against "Vercel notes"** (the Production deployment of the Hono server
  hasn't been verified yet).
- **Public site and web app, live: Cloudflare Workers static assets** at
  <https://pernce.com> (Worker `pernce-app`): the landing page at `/`, the
  store web build at `/app/` (the live one is still the offline-only build;
  the next deploy syncs with api.pernce.com, so deploy the API first:
  checklist) and the privacy notice at
  `/privacy` (`web/wrangler.app.jsonc`, `web/cloudflare/site-worker.ts`).
  `www.pernce.com` redirects there. Checked live on 2026-11-29. The domain is
  registered at Porkbun with its nameservers on Cloudflare. Redeploy with
  `pnpm run build:store-app` then `pnpm --filter @pernce/web
  deploy:store-app` (checklist below).
- **Public API Worker, built, tested and measured, ready to deploy (#38)**:
  the same Hono app on Workers with D1 for <https://api.pernce.com>
  (`web/wrangler.jsonc`). Every build of the app syncs with it by default
  (`mobile/README.md`, "Sync"). The CPU blocker went with scrypt (sync v2
  signs instead), and the Rate Limiting bindings throttle across isolates
  (below). What's left before launch is in the "Owner checklist", step 7.

The web app is installable as an iPhone PWA (Share, Add to Home Screen),
which replaces the 7-day sideload refresh; see `mobile/README.md`, "Web".

## The plan (decided 2026-10-21, revised 2026-11-18)

Everything has to run on free tiers.

1. **Done: the web app runs on SQLite.** One Drizzle schema and data layer
   serve every host. Money is integer minor units, and all-or-nothing
   writes use `db.batch()`, since D1 has no interactive transactions (see
   `web/src/db/batch.ts`).
2. **Done: personal instance on Vercel Hobby + Turso,** at
   <https://pernce.vercel.app>. A private deployment used by its owner
   alone, with its own Turso (libSQL) database. Setup steps are in
   `docs/deployment.md`, "Deploying to Vercel".
3. **Done: personal mobile build with sync** pointed at that instance
   (`pnpm run ios:device:personal` in `mobile/`; see `mobile/README.md`,
   "Sync"). Sign-ups are capped at one account (`SYNC_MAX_USERS=1`). Its
   web build is the personal web app, served from the same origin as the
   API.
4. **Done: Next.js dropped; one Hono app, two hosts.** `web/` is a
   framework-neutral Hono app (`web/AGENTS.md`). Vercel (personal) runs it
   as a Node function on libSQL; Cloudflare (public) runs it on Workers with
   D1. Same routes, paths, status codes and auth on both.
5. **Done for the web app: public Cloudflare deployment.** `pernce.com`
   was bought in 2026-11 at Porkbun (the rename to Pernce is done, GitHub
   issue #22), its nameservers moved to Cloudflare, and the store web app
   has been served there since 2026-11-22.
   The split app/API layout: the static store web app at `pernce.com`, the
   API Worker at `api.pernce.com`, which the app will call cross-origin
   (CORS for `https://pernce.com`). The API Worker's steps are 7 to 13 of
   the owner's checklist.

## Where things are

| | Vercel (personal) | Cloudflare (public) |
|---|---|---|
| Web app | personal build (`SYNC_URL=same-origin`), `web/public/` from `build:app`, app at the root, no landing page, served by the Vercel function itself (files bundled in via `vercel.json` `includeFiles`; SPA fallback in the app), COOP/COEP from `vercel.json` headers | store build (syncs with `api.pernce.com`), `web/public-store/app/` from `build:store-app` (`WEB_BASE_URL=/app`), landing page at `web/public-store/`, Workers static assets plus the site Worker (`wrangler.app.jsonc`, `cloudflare/site-worker.ts`, `cloudflare/_headers`) at `pernce.com` (`/app/` is the app) |
| API | `web/server.mjs`, esbuild bundle of `web/src/node-app.ts` (Node function), same origin | `web/src/worker.ts` (Worker), `api.pernce.com`, CORS for `https://pernce.com` |
| Database | Turso/libSQL (`DATABASE_URL`, `DATABASE_AUTH_TOKEN`) | D1 binding `DB` |
| Crons | Vercel Cron to `/api/cron/*` with `CRON_SECRET` | Cron Triggers to `scheduled()` (no secret) |
| Local | `pnpm run dev` (Node server, `file:local.db`) | `pnpm run dev:worker`, `pnpm run dev:store-app` |

How the database and settings reach the app: `createApp()` takes a
`createContext(env)`. Vercel/Node (`src/node-app.ts`) builds libSQL from
`process.env`; the Worker (`src/worker.ts`) builds Drizzle D1 from the
`DB` binding and the Worker's vars and secrets. `readEnv(c)` reads `c.env`
first, then `process.env`, per request, so nothing is read at import time
(Workers have none) and tests pass their own bindings. Details:
`web/AGENTS.md`.

The server holds no plaintext money data, only the sync store (ciphertext)
and reference data. The sync design (own `sync_users` and bearer tokens,
end-to-end encryption) doesn't depend on the host, and the client
(`mobile/src/sync/`) only needs the server's URL (`SYNC_URL`). The design is
in `docs/sync.md`.

## Free plan measurements (API Worker, 2026-11-18)

Limits are from Cloudflare's Workers limits page as read on 2026-11-18.
Free plan: **10 ms CPU per request, and per Cron Trigger**; 1 s start-up;
50 subrequests per request; 100,000 requests a day; 5 Cron Triggers per
account (this Worker uses 2); 128 MB memory. The page says there is **no
compressed size limit and the uncompressed limit is 64 MiB on both plans**
(it used to be 3 MB compressed on Free; measured below against both).
Static assets: 20,000 files per version, 25 MiB per file.

**Bundle** (`pnpm run build:worker`, `wrangler deploy --dry-run --outdir`,
wrangler 4.163.0, no login): **1586 KiB raw (`worker.js` 1,624,174 bytes),
294.5 KiB gzip** as wrangler reports it (297,854 bytes by `gzip -9`).
Largest parts: zod 738 KiB, nodemailer 482 KiB, drizzle-orm 181 KiB, hono
62 KiB, app and core 56 KiB, jose 34 KiB. It fits both the current limit
and the old 3 MB compressed one with room to spare. (nodemailer is the
SMTP mailer; see "Email on Workers".)

**CPU.** Measured in workerd locally (`wrangler dev`, local D1, wall time
per request, which is a good proxy where the work is CPU-bound; wrangler
doesn't report CPU) and in Node:

| Request | Result | Fits 10 ms? |
|---|---|---|
| prelogin, keys, small pull, cron auth | 1.2 to 1.6 ms wall (D1 and HMAC/JWT included) | yes |
| push of 10 records | 11 ms wall including local D1 round trips | likely (CPU share unknown) |
| push of 200 records (the maximum) | 17 to 19 ms wall | unknown; measure on Cloudflare |
| pull of 500 records (about 0.96 MB) | 19 ms wall | unknown; measure on Cloudflare |
| **login, sign-up, reset/confirm, delete account** | **about 16 to 18 ms wall** (scrypt N=16384, r=8, p=1: 18 to 21 ms CPU in Node) | **no** |
| daily FX refresh (153 currencies, parse + 4 upsert batches) | 7 to 12 ms wall in Node over in-memory SQLite, excluding the fetch | borderline |

**Verdict: the bundle fits the free plan; the hot path (token check,
small reads) fits; the four endpoints that run scrypt do not** (they would
fail with Cloudflare's CPU-exceeded error), and the larger pushes, pulls and
the FX cron are borderline and must be measured with real CPU numbers
(`wrangler tail` or the dashboard) after a first deploy. Options, none
applied:

1. **Workers Paid** (about $5 a month): CPU limit becomes 30 s by default.
   Simplest, but not free.
2. **Cheaper password hashing.** The server hashes the client's Argon2id-
   derived 256-bit auth key, never the password, so a slow server-side hash
   protects little: a stored hash of 256 random bits can't be brute-forced.
   A keyed `HMAC-SHA256` (or scrypt at N=4096, about 4 ms) would fit.
   `verifyPassword()` reads the cost from each stored hash, so old hashes
   keep verifying. This is a security design change, so it is not made here.
3. **Keep the sync sign-in endpoints on Vercel** (Node, no 10 ms limit) and
   run only the rest on Workers, or keep sync on Vercel altogether.
4. **Split by cost**: Argon2/scrypt-style work in a Durable Object or
   Workflows is not free either; not recommended.

**Sync v2 (2026-12-11).** The relay server (docs/sync-v2-plan.md) has no
scrypt: devices sign (Ed25519, WebCrypto) instead of sending a password-
derived key. Measured the same way (`wrangler dev`, local D1, wall time
including D1 round trips; `tsx scripts/bench-sync-worker.ts`, two runs):

| Request | Wall time | Fits 10 ms? |
|---|---|---|
| `token` (one Ed25519 verify, one guarded write) | 3.4 ms | yes |
| `link/:id/approve` (two list parses, one verify), 7 devices | 4.4 to 5.7 ms | yes |
| `rotate` with 7 devices (transition and list verify, 7 envelopes) | 3.7 to 4.2 ms | yes |
| `batches` POST, 3 KB | 2.3 to 2.4 ms | yes |
| `batches` GET, 20 batches | 3.4 to 4.4 ms | yes |
| `keys` | 2.5 to 2.8 ms | yes |

In Node, a full signed-list check (8 devices: parse with the curve checks
on each key, SHA-256, verify) costs about 0.9 ms of CPU, and a token's
verify about 0.2 ms. The server parses the list it stored without the
curve checks, since it checked them when it accepted the list. This
settles the CPU blocker for sync; real CPU numbers still come from
`wrangler tail` after a first deploy.

**Requests a day (silent push, #32).** Devices wake each other instead of
fast polling. After a device stores a batch the server sends a **silent
push** through Expo's free push service to the account's other devices
(`web/src/sync/push.ts`, `wakeDevices` in `common.ts`), which then sync. A
device syncs on open, on foreground, after an edit (debounced), on a push,
and on a **60 s foreground fallback poll** (`FALLBACK_POLL_MS` in
`mobile/src/lib/syncV2.ts`); the web, which has no push, polls every 60 s
only while the page is visible. Push is best-effort — iOS throttles
background `content-available` pushes and never delivers them to a
force-quit app, Android may defer them under Doze — so correctness never
depends on it; when it doesn't arrive, the 60 s poll catches up.

Budget: roughly **20 to 40 requests per active device per day**, so about
**2,500 to 5,000 active devices a day** within the free plan's 100,000
requests. If push is mostly undelivered the 60 s poll dominates: a device
open 30 minutes a day polls ~30 times, which stays in that range. **D1 rows
written** binds at about the same point: ~6 rows a batch (insert plus two
index entries, and the same again when the daily prune deletes it), so
100,000 ÷ ~30 ≈ 3,300 devices each sending ~5 batches a day. Pulls write
nothing (devices keep their own cursors); each signed-in request writes
`last_seen_at` at most hourly (`requireDevice` in `web/src/sync/http.ts`).
Fine for the personal instance; **measure both after the public API
deploys** (`wrangler tail` / the dashboard). The known cliff past the free
plan is **Workers Paid (about $5 a month)**: 10M requests and 50M D1 rows
written a day (research §7.5, §8). The push itself is one Expo HTTP call per
batch, awaited best-effort inside the request (it never fails the batch, and
it makes no call when no other device has a token); on Workers that is one
of the 50 allowed subrequests.

## Rate limiting on Workers

The sign-in, sign-up, email, link and recovery limiters are in-memory maps
(`web/src/lib/rate-limit.ts`). On Vercel they are per warm instance, which
the comment in that file accepts for one person. On Workers every isolate
has its own map, and isolates start and stop freely, so on their own they
don't stop a caller spreading requests across isolates.

So the Worker has two [Rate Limiting
bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
(`ratelimits` in `web/wrangler.jsonc`, free on every plan), checked in
front of the sync routes by `web/src/middleware/rateLimit.ts` and keyed on
the caller's address:

- `SYNC_LIMITER`: every `/api/sync/*` request, 600 a minute;
- `SYNC_AUTH_LIMITER`: the public POSTs (`signup`, `verify`, `token`,
  `recover`, `recover/confirm`, `recover/finish`, `start-over`,
  `start-over/finish`, `link`, `link/:id/join`), 20 a minute. Not the link
  poll, which a waiting device calls every few seconds.

A refusal is the same `429 rate_limited` as the in-memory limiters'. The
bindings count per Cloudflare location and only roughly, and their period
is at most 60 seconds, so the in-memory limiters stay behind them for the
hourly caps. Hosts without the bindings (Vercel, Node, the HTTP tests)
skip them. If abuse gets past them, add a WAF rate limiting rule on
`api.pernce.com/api/sync/*` too. The client address comes from
`CF-Connecting-IP` (`cloudflareClientIp`), never `X-Forwarded-For`, which
a caller can forge through Cloudflare.

## Email on Workers

Sign-up and reset codes go out through Gmail SMTP with nodemailer, which
connects over TCP/TLS. It is bundled into the Worker (482 KiB raw) and
loaded on first send. nodemailer connects to the address it looked up, and
workerd refuses TLS to an IP address, so `src/sync/email.ts` opens the
connection itself, by name (port 465 only). Connecting to Gmail this way
works from local workerd (2026-12-23); **a real send from the deployed
Worker still has to be tested** before launch. If it fails, replace the
mailer in `web/src/sync/email.ts` (a `Mailer` is one async function) with an
HTTPS email API call (Resend, Brevo...); `createSyncContext` is the only
place it is chosen. Without `SMTP_USER`/`SMTP_PASSWORD` the Worker answers
sign-up and reset with 503 (it is never "development"; set `NODE_ENV=
development` in `.dev.vars` to print codes to the dev log).

## Never roll back past the ISO decimals change

Once the deploy that gives the 3-decimal currencies (BHD, IQD, JOD, KWD,
LYD, OMR, TND) their third decimal (mobile migration 0005, `CHANGELOG.md`)
is live, **never roll either host back to an older build**: no Vercel
Instant Rollback or redeploy of an older deployment of `pernce`, and no
`wrangler rollback` or older `deploy:store-app` for pernce.com. Each
browser converts its own database when it opens the new app, and an older
app reads the converted amounts in the old precision: KWD 1.234 shows as
12.34. If someone then edits such a row, the older app saves and syncs the
wrong amount, and newer builds read it as an old value and multiply it by
10 again, so the error reaches every device. Fix problems with a newer
deploy instead. To read data from before the change, use an older app on
its own, with an empty database and sync off, and import a version 2 backup
made before the update. Nothing else changed in storage: whole-unit
currencies like JPY keep their cents.

## Vercel notes

- `web/vercel.json` sets `"framework": "hono"`, which overrides the
  project's Framework Preset (the project was created as a Next.js one), so
  no dashboard change is required. After a deploy check Settings → Build & Deployment:
  Framework Preset shows Hono (or Other), Output Directory is blank or
  `public`, and the Install and Build commands are the ones from
  `vercel.json` (they override the dashboard). Root Directory stays `web`,
  and keep "Include source files outside of the Root Directory" on.
- **How Vercel's Hono preset builds this** (found with a local `vercel
  build`; without the bundle step below the function fails with
  `FUNCTION_INVOCATION_FAILED`):
  - It picks the entry after the build command, by name (`app`, `index`,
    `server`, then the same under `src/`) among files that import `hono`, and
    transpiles TypeScript file by file without bundling. Node's ESM loader
    then can't resolve the extensionless relative imports or `@pernce/core`
    (whose `exports` point at `.ts`). So `pnpm run build` ends with
    `scripts/bundle-server.mjs`: esbuild bundles `src/node-app.ts`, `src/` and
    `@pernce/core` into `web/server.mjs` (git-ignored), every other
    dependency external so Vercel traces `node_modules` (libsql's native
    binary included). `server.mjs` keeps a literal `from "hono"`, which the
    builder requires, and is the only entry candidate (more than one prints a
    "Multiple entrypoints" warning).
  - Its static step lists `public/**/*` for the CDN *before* the build
    command runs, so the generated export never reaches the CDN (the
    `.vercel/output/static` folder doesn't exist). The function therefore
    serves the web app: `vercel.json` `functions."web/server.mjs".includeFiles`
    (`web/public/**`, relative to the repository root) copies the export
    into the function, `src/web-app-files.ts` serves it with long immutable
    caching for hashed files and revalidation for `index.html` and `sw.js`,
    and returns `index.html` for other GET/HEAD paths (deep links). The CDN
    caches the immutable responses.
  - Any `rewrites` entry in `vercel.json` prints "Internal rewrites in
    backend framework projects now route requests using the rewritten
    destination path", so there are none; the fallback is in the app.
  - Vercel (like wrangler) skips directories named `node_modules`, which is
    where Expo puts its fonts and package images
    (`assets/node_modules/.pnpm/...`); `mobile/scripts/pwa.mjs` renames them
    to `assets/vendor/...` after each export, and rewrites the references.
- **Trade-off of function-served static files** (accepted by the owner for
  now): every un-hashed response (`index.html` on every load and deep link,
  `sw.js`, the manifest, icons) is a function invocation (no `s-maxage`, no
  ETag): roughly a few invocations per app load, within Hobby's free
  invocation allowance for one user. Cold starts load the libsql native
  module. Hashed bundles and fonts are immutable and served from the edge
  cache after the first request. Revisit options: a prebuilt
  `.vercel/output` (static on the CDN, our own `config.json` routes), or
  serving the personal app from Cloudflare too.
- Missing build files: `/_expo/...`, `/assets/...` and any path whose last
  segment has an extension are a JSON 404 on the Node server and the Vercel
  function, never `index.html` (the service worker's `cache.addAll` would
  otherwise cache an HTML page as a script after a redeploy). Immutable
  caching is decided from the file that was found, not the requested path.
  On Cloudflare the site Worker (`web/cloudflare/site-worker.ts`) does the
  same for `/app`: a missing file is a plain 404, never `index.html`.
- Verified on a preview deployment (2026-11-18, no app env vars): `/`,
  `/settings`, `/accounts/x`, `/sw.js` and `/favicon.ico` answer 200 with
  COOP and COEP (the HTML and `sw.js` with `max-age=0, must-revalidate`);
  the hashed entry bundle and a font answer 200 with `max-age=31536000,
  immutable` and are `x-vercel-cache: HIT` from the second request;
  `/api/fx` is a JSON 500 (no `DATABASE_URL` on previews), `/api/nope` a 404
  JSON, `/api/sync/pull` and `/api/cron/fx-rates` 401 JSON, all without
  COOP/COEP or CORS headers. The Production deployment has not been checked
  this way yet; use the post-deploy check below.
- After a deploy check (`curl -I`): `/`, a deep link such as `/settings`, and
  `/sw.js` return the app files with `Cross-Origin-Opener-Policy:
  same-origin` and `Cross-Origin-Embedder-Policy: require-corp`; `/api/fx`
  returns JSON without those headers; `/api/nope` is
  `{"error":"Not found"}` with a 404; `/api/sync/pull` is a 401 JSON; the
  Crons tab lists the two jobs. Preview deployments have no database
  settings (they are Production-only), so database routes answer a JSON 500
  there: expected.
- Environment variables: `DATABASE_URL`,
  `DATABASE_AUTH_TOKEN`, `SESSION_SECRET`, `CRON_SECRET`, `SMTP_USER`,
  `SMTP_PASSWORD`, `SYNC_MAX_USERS`; `NODE_ENV=production` is set by Vercel.
  Optional `EXPO_ACCESS_TOKEN` only if the Expo project turns on push
  security (#32; the silent wake push works without it by default).
  The CORS allow-list is `ALLOWED_ORIGINS` (the older name `WEB_APP_ORIGINS`
  still works); neither is set on Vercel.
- HTTP behaviour worth knowing: a trailing-slash path doesn't redirect
  (`/api/fx/` is a 404); `/api` itself is a JSON 404 like
  other unknown API paths; unknown `/api/sync/*` paths are JSON 404s after
  authentication (not an HTML page); unexpected errors outside the sync
  routes are `{"error":"Internal server error"}` 500s.

## pernce.com layout and the landing page

`pnpm run build:store-app` builds `web/public-store/`; the Worker
(`wrangler.app.jsonc`, `main: cloudflare/site-worker.ts`, assets binding
`ASSETS`, `not_found_handling: "none"`, `html_handling: "none"`) tries static
assets first and runs the script only on a miss, so asset hits stay free
requests and the Worker handles only navigations.

| Path | Served by | What |
| --- | --- | --- |
| `/` | Worker, then `/index.html` | landing page (no COOP/COEP) |
| `/site/*`, `/favicon.*`, `/robots.txt`, `/sitemap.xml`, `/og.png`, `/apple-touch-icon.png` | assets | landing CSS, JS, images, fonts, metadata |
| `/sw.js` | asset | the **retire worker** (below) |
| `/privacy` | Worker, then `/privacy.html` | the privacy notice (`/privacy/` is a 301 to it) |
| `/app` | Worker | 301 to `/app/` (query kept) |
| `/app/`, `/app/<route>` | Worker, then `/app/index.html` | the store app, 200, COOP/COEP set by the Worker |
| `/app/<file>` | assets | app files, COOP/COEP from `_headers` (`/app/*`) |
| `/api`, `/api/*` | Worker | 404, `text/plain` (the API is on `api.pernce.com`) |
| other path without a file extension | Worker | 301 to `/app` + path + query (old links such as `/settings`) |
| any missing file | Worker | 404, `text/plain` |

**The retire worker.** Before this layout the app lived at `/` with a service
worker at `/sw.js` (scope `/`) that answered every navigation with the cached
app, so a returning browser would never see the landing page. `/sw.js` is now
`web/site/sw.js`: a returning browser's update check finds it, it installs
with `skipWaiting`, and on activation it deletes every cache named `pernce-*`
except the new app's `pernce-app-*`, unregisters itself and reloads open
pages (which then come from the network). It never touches IndexedDB or OPFS,
so the user's data, which belongs to the origin, is still there at `/app/`.
An installed home-screen app keeps `start_url: "/"` until its manifest
refreshes; the landing page's first inline script sends a standalone window to
`/app/`. `web/tests/site/migration.spec.ts` plays the upgrade (old root build
with the previous `pwa.mjs`, then the new deploy on the same origin) and is the
gate for this. The retire worker can be removed once nobody is expected to
still have the old worker (a few months).

The page's CSP is a `<meta>` tag: `default-src 'self'`, inline script only for
that redirect (by hash, computed at build time), `style-src 'self'` (the page
has no inline styles: bar widths are `<progress>` values and SVG attributes,
colours are classes), no third-party requests, no analytics.
`index.html` asks for `/site/site.css`, `site.js` and the images with `?v=<content hash>`
(build-store-app.mjs), so `/site/*` is cached for a year and a new page never
renders against an older stylesheet.

**No analytics.** Cloudflare Web Analytics was turned off in the dashboard on
2026-11-29. When it's on, Cloudflare adds its script
(`static.cloudflareinsights.com`) to every HTML page on the zone, so the pages
also keep it out themselves:

- The landing page's CSP blocks it.
- The app's HTML (`/app/`, its routes and `/app/index.html`) and the
  privacy notice (`/privacy`, `/privacy.html`) are sent with
  `Cache-Control: ..., no-transform`, which stops Cloudflare adding it. It's
  set in both `cloudflare/site-worker.ts` and `cloudflare/_headers`. The
  privacy notice's CSP also blocks every script.

Before turning it back on, update the privacy notice. Its text
(`web/site/privacy.html`) must match what the site and the app send, including
the exchange rate services (`core/src/fx.ts`). The tests can't see what
Cloudflare adds, so check the live pages after each deploy (step 4 below).

### Landing page deploy (owner)

The first one is done; repeat this for each deploy. In this order, from the
repo root:

1. `pnpm run build:store-app` and `pnpm run test:site` (the same run as CI).
2. `pnpm --filter @pernce/web build:store-worker` (dry run, no login).
3. `pnpm --filter @pernce/web deploy:store-app` (one deploy replaces the old
   root app, the Worker and the assets together).
4. Check with `curl -I`: `/` is 200 with no COOP/COEP; `/app` is a 301 to
   `/app/`; `/app/` and `/app/settings` are 200 with
   `Cross-Origin-Embedder-Policy: require-corp` and
   `Cross-Origin-Opener-Policy: same-origin`; `/settings?x=1` is a 301 to
   `/app/settings?x=1`; `/app/nope.js` and `/_expo/x.js` are 404; with a
   browser's `User-Agent` and `Accept: text/html`, `/`, `/app/`,
   `/app/settings`, `/app/index.html` and `/privacy` have no
   `cloudflareinsights` in them;
   `/sw.js` contains `registration.unregister`; `/app/sw.js` has
   `pernce-app-`.
5. In a browser that used the old app (Chrome profile with the data): open
   <https://pernce.com>; it may need one reload to show the landing page; then
   <https://pernce.com/app/> must show the same accounts. In DevTools,
   Application, Service Workers should list only `/app/`. An iPhone
   home-screen copy opens into `/app/` (re-add it from `/app/` if it keeps
   the old icon).
6. Run Lighthouse on `/` (mobile and desktop) and check the social card
   (`/og.png`) in a link preview.

## Owner checklist

All external steps are yours. 1 to 5 are done: pernce.com and its `www`
redirect are live. They're kept for reference, and 4 is how to redeploy. 6
is worth repeating after a deploy. 7 to 14 put sync live (#38).

**Don't redeploy pernce.com (step 4) before api.pernce.com answers (step
11).** Since #38 the store build syncs with the API, and until it is up the
app's sync screens only fail.

1. **Cloudflare account and nameservers.** `pernce.com` is registered at
   Porkbun. Use your *personal* Cloudflare account: add the site to it (Free plan, "Add a domain"), let Cloudflare
   scan or clear the DNS records, then in Porkbun (Domain Management →
   Authoritative Nameservers) replace the nameservers with the two Cloudflare
   gives you. Wait until the zone shows Active (propagation can take a few
   hours). The custom domain below only attaches if the zone is in the same
   account you deploy to.
2. **Log in** from `web/`: `pnpm exec wrangler login`.
3. **Pick the account.** Run `pnpm exec wrangler whoami`. Your login may be
   a member of several accounts: confirm the one marked as your personal
   account is the one to use, then `export CLOUDFLARE_ACCOUNT_ID=<that
   account's id>` in the shell you deploy from (or add `"account_id"` to the
   wrangler configs yourself). No config sets it, so a deploy never silently
   picks another account. Do this before any `deploy` or `d1 create`.
4. **Deploy pernce.com**: `pnpm run build:store-app`, then
   `pnpm --filter @pernce/web deploy:store-app` (`wrangler deploy -c
   wrangler.app.jsonc`). Its `routes` entry attaches `pernce.com` as a
   Custom Domain (it creates the DNS record and certificate; it fails if the
   apex already has a conflicting CNAME record: delete that record first).
   Check it with "Landing page deploy" above.
5. **`www` redirect.** In the zone's DNS add a proxied record for `www`
   (an `AAAA` to `100::`, proxy on) so the hostname reaches Cloudflare, then
   Rules → Redirect Rules → create: when Hostname equals `www.pernce.com`,
   Dynamic redirect to `concat("https://pernce.com", http.request.uri.path)`,
   status 301, preserve query string. (An assets-only Worker can't redirect
   by hostname, and `_redirects` can't match hosts.)
6. **Install check**: open <https://pernce.com/app/> on an iPhone, Add to
   Home Screen. The public app has its own origin, so its data is separate
   from the `pernce.vercel.app` web app's.

Google Drive backups (#36, optional): the web apps back up to Drive only
when built with `GOOGLE_WEB_CLIENT_ID`. The Google Cloud project, consent
screen, web and Android clients, and the redirect URIs
(`https://pernce.com/app/`, `https://pernce.vercel.app/`) are in
[mobile/README.md](../mobile/README.md), "Backups". Then set the variable
in Vercel's project environment (for `build:app`) and in the shell that
runs `build:store-app` before step 4.

Putting sync live (#38):

7. **Launch blockers still open.** The CPU blocker is gone (sync v2 has no
   scrypt; measured above) and the Rate Limiting bindings are in
   `wrangler.jsonc` (see "Rate limiting on Workers"). Still open:
   - **email from workerd**: test sending (codes and the new-device,
     removal, recovery and idle notices) from the deployed Worker, or from
     `pnpm run dev:worker` with the SMTP secrets in `web/.dev.vars`;
   - **device testing**: the camera scanner, the OS unlock prompts, an
     Android biometrics change on a real phone, on a store build, and the
     silent wake push (#32) actually reaching another phone after a batch
     (it needs the EAS push credentials and a native build; iOS delivery is
     best-effort);
   - **sync screens in French**: they're English only
     (`mobile/src/components/Sync*.tsx`), written when one person used them;
   - **sign-up cap**: `SYNC_MAX_USERS` is 100; raise it when the launch
     needs more (a redeploy);
   - **privacy notice**: check `/privacy` covers the relay (an email
     address, public keys and sealed batches kept 30 days) and Expo's push
     service (a device's push token, and a wake-up with no content).
8. **Create the database**: `pnpm exec wrangler d1 create pernce` (after
   step 3). Put the printed id in `database_id` in `web/wrangler.jsonc`
   (replace the all-zero placeholder) and commit it.
9. **Apply the migrations**: `pnpm exec wrangler d1 migrations apply DB
   --remote` from `web/` (it reads `web/drizzle/`; run it again after every
   `pnpm run db:generate`). No seed script is needed on D1: the first run of
   the 06:00 job adds every currency and its rate. To fill them at once, call
   the cron route (needs `CRON_SECRET`, below) or use the dashboard's
   "trigger" for the Cron Trigger.
10. **Set the secrets** (`pnpm exec wrangler secret put <NAME>`, each prompts
    for the value): `SESSION_SECRET` (`openssl rand -base64 32`),
    `SMTP_USER`, `SMTP_PASSWORD` (a Gmail app password, or the keys of
    whatever mailer replaces it), optionally `CRON_SECRET` (only needed
    to call `/api/cron/*` by hand; Cron Triggers don't use it), and
    optionally `EXPO_ACCESS_TOKEN` (only if the Expo project turns on push
    security; #32). Variables
    in `wrangler.jsonc` `vars`: `ALLOWED_ORIGINS=https://pernce.com`,
    `SYNC_MAX_USERS`, `SYNC_PUBLIC_ORIGIN=https://api.pernce.com` (the
    audience devices sign for; already set),
    `SYNC_START_OVER_DELAY_MS=259200000` (the 72-hour start-over delay, D6;
    already set; leave it unset on the personal Vercel instance); also
    optional `SYNC_QUOTA_BYTES`. On Vercel, set `SYNC_PUBLIC_ORIGIN` to
    `https://pernce.vercel.app` too.
11. **Deploy the API**: `pnpm --filter @pernce/web deploy:worker`
    (`wrangler deploy`, the default config; it creates the two rate
    limiters), then attach `api.pernce.com`: add `"routes": [{ "pattern":
    "api.pernce.com", "custom_domain": true }]` to `wrangler.jsonc` and
    deploy again (or Workers & Pages → pernce-api → Settings → Domains &
    Routes). Check `curl https://api.pernce.com/api/fx`, that the two Cron
    Triggers are listed, and that the deploy output lists `SYNC_LIMITER`
    and `SYNC_AUTH_LIMITER`.
12. **Redeploy pernce.com** (step 4). `build:store-app` bakes
    `SYNC_URL=https://api.pernce.com` into the app; CI checks the export
    carries it. Phone builds (EAS, `ios:device`) use it too unless
    `SYNC_URL` says otherwise (`mobile/README.md`, "Sync").
13. **End to end**: on <https://pernce.com/app/>, create a sync account
    (the code arrives by email), then link a second browser or phone by its
    code, add a transaction on one and see it on the other. This is #38's
    "done when".
14. **Decide the personal instance's future.** pernce.vercel.app keeps
    working as is (its web app is built with `SYNC_URL=same-origin`; phones
    from `ios:device:personal` sync there). To move to the Worker instead:
    on each device, Settings → Sync, leave, then create an account on
    api.pernce.com and link the others (the data stays on the devices and
    uploads again); then take the Vercel project down ("Takedown
    checklist").

## Takedown checklist

1. **Back up production data.** Install the Turso CLI and log in
   (`turso auth login`). Find `<db-name>` with `turso db list` (or take it
   from the host in the Vercel project's `DATABASE_URL`:
   `libsql://<db-name>-<org>.turso.io`). Then:

   ```bash
   turso db shell <db-name> .dump > ~/pernce-prod-backup.sql
   ```

   Keep a copy somewhere other than the laptop. (The server only holds
   ciphertext and reference data; people's own data lives on their devices.)
2. **Delete the Vercel project.** Settings → General → Delete Project. This
   removes the deployments, the `*.vercel.app` URL, both crons, the env vars
   and the GitHub link.
3. **Delete the Turso database** (`turso db destroy <db-name>`). This is
   permanent.
4. **Clean up locally.** Remove the `DATABASE_URL` and `DATABASE_AUTH_TOKEN`
   values from `web/.env` / `web/.env.local`.

Not affected: the apps' local data (offline-first), and CI (`db:verify` runs
on in-memory libSQL).

## History

Notes that only matter for installs and databases that predate the current
setup.

### Upgrading to the Pernce rename (owner procedure)

The rename changes the sync key-derivation labels, so the old sync account
can't sign in any more, and with `SYNC_MAX_USERS=1` the server refuses a new
sign-up (`403 signups_closed`) while the old `sync_users` row exists. Do the
steps in this order:

1. **Before deploying**, as a precaution, export a backup from the old phone
   app (Export backup) and from the old web app at
   <https://pernce.vercel.app>. Keep both files.
2. Deploy the rename (merge to `main`; Vercel deploys it).
3. Empty all the sync tables on Turso (the schema's sync tables are
   `sync_users`, `sync_records`, `sync_sessions` and `email_tokens`; leave
   `currencies` and `exchange_rates` alone). Log in first with
   `turso auth login`. Find `<db-name>` with `turso db list` (or take it
   from the host in the Vercel project's `DATABASE_URL`:
   `libsql://<db-name>-<org>.turso.io`). Children first, then users:

   ```bash
   turso db shell <db-name> "DELETE FROM sync_records; DELETE FROM sync_sessions; DELETE FROM email_tokens; DELETE FROM sync_users;"
   ```

   Check with `turso db shell <db-name> "SELECT count(*) FROM sync_users;"`
   (0).
4. Update the phone app in place (install the new build over the old one;
   the native ID `com.kofiad.perance` deliberately stayed for that upgrade,
   so it is the same app and keeps its data (the ID later became
   `com.pernce.app`; see `mobile/README.md`), including its `perance.db` database). On first
   launch it notices the sync account is gone and shows sync as signed out;
   register sync again. If something went wrong, import the phone backup
   from step 1 (Import JSON backup; set up a profile first, because
   importing only applies the backup's name and base currency to a profile
   that already exists, while accounts, transactions, budgets and
   categories import either way).
5. Open <https://pernce.vercel.app>. It keeps its local data (it is copied
   from the old storage name on first load); sign in to sync and pull, or
   import the web backup instead. Other devices: register or sign in the
   same way.

### Takedown checklist while the database was on Neon (Postgres)

1. **Back up production data.** `pg_dump` isn't installed by default.
   Install it with `brew install libpq`, then run this from `web/`
   (`DATABASE_URL` lives in `web/.env`):

   ```bash
   $(brew --prefix libpq)/bin/pg_dump \
     "$(grep '^DATABASE_URL' .env | cut -d= -f2- | tr -d "\"'")" \
     -Fc -f ~/pernce-prod-backup.dump
   $(brew --prefix libpq)/bin/pg_restore -l ~/pernce-prod-backup.dump | head   # sanity check
   ```

   Keep a copy of the dump somewhere other than the laptop.
2. **Delete the Vercel project.** Go to Settings → General → Delete Project.
   This removes the deployments, the `*.vercel.app` URL, both crons, the env
   vars and the GitHub link. If the database shows up under the project's
   **Storage** tab (created through Vercel's Neon integration), delete it
   there first, because deleting the project alone leaves it running.
3. **Delete the Neon project.** It's `ep-rapid-queen-…` in us-east-1. Go to
   console.neon.tech → Settings → Delete project. This is permanent and
   takes the branches and backups with it.
4. **Clean up locally.** Remove the dead Neon `DATABASE_URL` from
   `web/.env` / `web/.env.local`, or point it at a local Postgres.

Not affected: the mobile app (offline-only), and CI (`db:verify` runs on
in-memory libSQL).
