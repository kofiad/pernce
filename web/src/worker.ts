// SPDX-License-Identifier: AGPL-3.0-only
import { createApp } from "./create-app";
import { FX_RATES_CRON, SYNC_PRUNE_CRON, pruneSync, refreshRates } from "./cron";
import { d1FromEnv } from "./db/d1";
import { cloudflareClientIp } from "./sync/http";
import { createSyncContext } from "./sync/context";
import type { AppEnv } from "./types";

/** The API on Cloudflare Workers (api.pernce.com): the same app as
 * src/node-app.ts with D1 bound as `DB` (wrangler.jsonc) instead of libSQL, and
 * Cron Triggers instead of Vercel Cron. Everything the app reads comes from
 * the Worker's `env` (vars, secrets, bindings) per request; Workers have no
 * process.env at import time.
 *
 * The store app syncs with it (#38); deploying it is the owner's checklist
 * in docs/web-deployment.md.
 *
 * Limits of this host, written down in docs/web-deployment.md:
 * - the in-memory rate limiters (src/lib/rate-limit.ts) count per isolate,
 *   so the Rate Limiting bindings in wrangler.jsonc (SYNC_LIMITER,
 *   SYNC_AUTH_LIMITER; src/middleware/rateLimit.ts) are what throttle a
 *   caller across isolates;
 * - sync v2 has no password hashing: its heaviest requests (approving a link,
 *   rotating keys) measured 4 to 6 ms in workerd, under the free plan's 10 ms
 *   of CPU per request (docs/web-deployment.md). */
const app = createApp({
  createContext: (env) => createSyncContext(env, d1FromEnv(env)),
  clientIp: cloudflareClientIp,
});

export default {
  fetch: app.fetch,

  /** Cron Triggers call this instead of making an HTTP request, so there's
   * no CRON_SECRET to check: the same functions the cron routes run. */
  async scheduled(controller: { cron: string }, env: AppEnv, ctx: { waitUntil(p: Promise<unknown>): void }) {
    const context = createSyncContext(env, d1FromEnv(env));
    const run =
      controller.cron === FX_RATES_CRON
        ? refreshRates(context)
        : controller.cron === SYNC_PRUNE_CRON
          ? pruneSync(context)
          : Promise.reject(new Error(`No job is scheduled for "${controller.cron}".`));
    // waitUntil keeps the Worker alive until the job ends; a rejection is
    // logged by the runtime and shows as a failed Cron Trigger.
    ctx.waitUntil(run);
    await run;
  },
};
