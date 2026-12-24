# Deployment

How the server and the web app are hosted: on Cloudflare, from `web/`. The
public web app at pernce.com and the API Worker it syncs with,
api.pernce.com (#38), are live. For status, free-plan measurements and the
owner's checklist see [web-deployment.md](web-deployment.md); for local
development see [development.md](development.md).

## Deploying to Cloudflare

Two Workers,
two configs, both on free tiers; neither sets an `account_id` (a login can
see several Cloudflare accounts: run `wrangler whoami` after `wrangler
login`, make sure the account is your personal one, and `export
CLOUDFLARE_ACCOUNT_ID=<its id>` before any deploy). The step-by-step owner
checklist, the free-plan measurements and the caveats are in
`docs/web-deployment.md`.

- **pernce.com** (`web/wrangler.app.jsonc`): the landing page (`web/site/`)
  at `/` and the store build (syncing with api.pernce.com) under `/app`, as Workers static
  assets with a small Worker script (`web/cloudflare/site-worker.ts`) for
  what no asset matches (`/`, `/app/` and its client-side routes, 301s for
  old root-level app links).
  `pnpm --filter @pernce/web build:store-app` builds both into
  `web/public-store/` and adds
  `web/cloudflare/_headers` (COOP/COEP for `/app/*`); the config attaches
  the `pernce.com` custom domain. Deploy with `pnpm --filter @pernce/web deploy:store-app`,
  which builds, checks and tests it first (settings: `web/pernce.com.env`).
  `www.pernce.com` redirects to the apex with a Redirect Rule (an
  assets-only Worker can't redirect by hostname): `docs/web-deployment.md`.
- **API Worker** (`web/wrangler.jsonc`, <https://api.pernce.com>): `src/worker.ts`,
  the same Hono app with a D1 binding (`DB`), CORS for `ALLOWED_ORIGINS`
  (`https://pernce.com`), Cron Triggers for the two jobs and two Rate
  Limiting bindings. **Live since 2026-12-24.** The store app
  syncs with it, so deploy API changes before redeploying pernce.com. `pnpm --filter @pernce/web build:worker` bundles it
  (`wrangler deploy --dry-run`: no login, nothing uploaded).
  `drizzle-kit`'s `web/drizzle/` SQL files are what `wrangler d1
  migrations apply` reads (`migrations_dir`); a fork puts its own
  `database_id` in `wrangler.jsonc` (`wrangler d1 create`).
  Secrets (`wrangler secret put`): `SESSION_SECRET`, `SMTP_HOST`,
  `SMTP_USER`, `SMTP_PASSWORD`. Its in-memory rate limiters don't work across isolates
  and scrypt sign-in is over the free plan's 10 ms CPU: read
  `docs/web-deployment.md` ("Free plan measurements", "Rate limiting")
  before making it public.

