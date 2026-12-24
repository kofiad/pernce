# `@pernce/web`: the server

One framework-neutral [Hono](https://hono.dev) app, no Next.js. It is the
API (sync, `/api/fx`, two crons) and runs on Cloudflare Workers, or on Node
for local development. Read this before
touching `web/`; the repo-wide rules are in the root `CLAUDE.md`.

## Layout

- `src/create-app.ts`: `createApp({ createContext, clientIp?, staticFiles? })`
  builds the whole app. It never touches `process.env` or a database at
  import time: each request gets a `SyncContext` (database, mailer, clock,
  settings) from the host's `createContext(env)`, built lazily by
  `c.var.getCtx()`.
- `src/worker.ts`: the Cloudflare Worker entry. D1 (`DB` binding), CORS from
  `ALLOWED_ORIGINS`, `scheduled()` for the crons. Config: `wrangler.jsonc`.
- `src/node.ts`: the local server (`pnpm run dev`, `pnpm start`): the API on
  libSQL (`file:local.db`).
- `src/web-app-files.ts`: serves a web export (files, then `index.html` for
  other GET/HEAD paths). Only the browser tests' server uses it
  (`tests/e2e-sync/server.ts`).
- `src/routes/`, `src/middleware/`: the routes (`methods()` also gives the
  405/OPTIONS answers), CORS, and the COOP/COEP app-shell headers.
- `src/env.ts`: `readEnv(c)` reads `c.env` (Worker bindings, test
  bindings), then `process.env`. Always per request.
- `src/db/`: `schema.ts`, `batch.ts` (`DbClient`, `runBatch`, `chunkRows`),
  `libsql.ts`, `d1.ts`. Both drivers are Drizzle async SQLite, so queries
  are written once.
- `src/sync/`, `src/lib/`, `src/cron.ts`: the sync services (take a
  `SyncContext`; the design is in `docs/sync-v2-plan.md`), the in-memory rate limiters, the FX refresh,
  the two cron jobs.
- `site/`: the landing page for pernce.com (plain HTML, CSS, a little JS, the
  retire `sw.js`, `img/`), copied into `public-store/` by `build:store-app`.
  `cloudflare/`: `site-worker.ts` (the Worker in front of the static assets
  on pernce.com: `/`, `/app/...`, old-link redirects; runs only on asset
  misses) and `_headers`. `tests/site/`: Playwright tests (`pnpm run
  test:site`, after `build:store-app`); `playwright.config.ts` starts
  `wrangler dev -c wrangler.app.jsonc`.
- `test/`: HTTP tests of the app (`app.request()` over in-memory libSQL) and
  of the Worker handlers over a local D1. `scripts/`: `db:verify` (sync
  checks on in-memory libSQL), `db:verify:d1` (the same on local D1),
  `seed.ts`, `build-store-app.mjs`.

## Rules

- **D1 compatibility.** No interactive transactions (ESLint bans
  `.transaction(`): all-or-nothing writes use `runBatch()` with guards.
  Keep inserts under 100 bound parameters (`chunkRows()`). No
  `ON DELETE CASCADE`: delete child rows explicitly.
- **No globals for config or the database.** Workers have no `process.env`
  at import time. Read settings through the context or `readEnv(c)`; pass
  the db through `SyncContext`. Don't import `src/db/libsql.ts` from code
  the Worker bundles (it would pull `@libsql/client` in).
- **Same API on Workers and Node**: paths, methods, status codes, bodies, bearer
  auth. Behaviour that differs by host is a `createApp` option
  (`clientIp`, `staticFiles`), never an `if (cloudflare)`.
- **Production deps.** Anything `src/` (minus `node.ts`) imports, plus
  TypeScript and `@types/node` for `pnpm run build`, belongs in `dependencies`. Wrangler,
  tests, tsx, drizzle-kit and the Node server's dependencies are dev-only.
  `tsconfig.json` checks the server alone;
  `tsconfig.tools.json` the rest.
- **In-memory rate limiters** (`src/lib/rate-limit.ts`) are per isolate on
  Workers, where they are close to ineffective; the Rate Limiting bindings
  in front do the work (docs/web-deployment.md). Don't weaken either.
- Keep the cron schedules in step in `src/cron.ts` and `wrangler.jsonc` (a
  test checks).
- Serving the web app: the site Worker does it (`wrangler.app.jsonc`,
  `cloudflare/site-worker.ts`, `cloudflare/_headers`). `web-app-files.ts` and
  `appShellHeaders` mirror its headers for the browser tests: change them
  together.
- Export paths: `mobile/scripts/pwa.mjs` renames Expo's
  `assets/node_modules/...` (and `.pnpm`) directories to `assets/vendor/...`
  after every export, because wrangler skips directories named `node_modules`.
  Don't undo it.

## Commands

```bash
pnpm run dev                 # Node server on :3000, watches src/
pnpm run dev:worker          # wrangler dev, local D1 (migrate it first: db:migrate:d1:local)
pnpm test                    # HTTP + Worker tests
pnpm run db:verify           # sync checks, in-memory libSQL
pnpm run db:verify:d1        # the same checks, local D1 in workerd
pnpm run typecheck           # server (prod deps) + tools
pnpm run build               # type-check of the server: tsc --noEmit
pnpm run build:worker        # wrangler deploy --dry-run: bundle size, no login
pnpm run build:store-app     # landing page + store app under /app -> public-store/
pnpm run build:store-worker  # wrangler dry run of the pernce.com Worker
pnpm run deploy:store-app    # the guarded pernce.com deploy (owner); --dry-run for all but the upload
pnpm run test:site           # Playwright, needs build:store-app first
```
