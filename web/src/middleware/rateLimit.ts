import type { MiddlewareHandler } from "hono";
import { readEnv } from "../env";
import { errorResponse, type ClientIp } from "../sync/http";
import { rateLimited } from "../sync/errors";
import type { HonoEnv } from "../types";

/** A Workers Rate Limiting binding (wrangler.jsonc `ratelimits`):
 * https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ */
export type RateLimitBinding = { limit(options: { key: string }): Promise<{ success: boolean }> };

export type RateLimitEnv = {
  /** Every /api/sync/* request, per caller address. */
  SYNC_LIMITER?: RateLimitBinding;
  /** The public requests that create accounts, send email, sign in, recover,
   * start over or link a new device, per caller address. */
  SYNC_AUTH_LIMITER?: RateLimitBinding;
};

/** POST paths under /api/sync that need no access token. The link poll
 * isn't here: a new device polls it every few seconds while it waits. */
const PUBLIC_POST = /^\/api\/sync\/(signup|verify|token|recover|recover\/confirm|recover\/finish|start-over|start-over\/finish|link|link\/[^/]+\/join)$/;

/** Rate limits that hold across Worker isolates, in front of the sync API.
 * The in-memory limiters (src/lib/rate-limit.ts) still run after these: on
 * a Worker they count per isolate, so these bindings are what actually
 * throttles a caller there. Hosts without the bindings (Node, Vercel,
 * tests that don't pass them) skip this. Cloudflare counts per location
 * and only roughly, which is fine for a brake on abuse. */
export function syncRateLimit(clientIp: ClientIp): MiddlewareHandler<HonoEnv> {
  return async (c, next) => {
    if (c.req.method === "OPTIONS") return next();
    const env = readEnv(c);
    const ip = clientIp(c.req.raw.headers);
    const limiters = [env.SYNC_LIMITER];
    if (c.req.method === "POST" && PUBLIC_POST.test(c.req.path)) limiters.push(env.SYNC_AUTH_LIMITER);
    for (const limiter of limiters) {
      if (limiter && !(await limiter.limit({ key: ip })).success) return errorResponse(c, rateLimited());
    }
    return next();
  };
}
