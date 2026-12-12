// SPDX-License-Identifier: AGPL-3.0-only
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

/** The key a caller is counted under: an IPv4 address as is, an IPv6
 * address by its /64. One IPv6 subscriber usually holds a whole /64, so
 * counting single addresses would let a caller rotate past every limit. */
export function rateLimitKey(ip: string): string {
  const bare = ip.split("%")[0];
  if (!bare.includes(":")) return bare;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare);
  if (mapped) return mapped[1];
  const [head, tail] = bare.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return bare;
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}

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
    const ip = rateLimitKey(clientIp(c.req.raw.headers));
    const limiters = [env.SYNC_LIMITER];
    if (c.req.method === "POST" && PUBLIC_POST.test(c.req.path)) limiters.push(env.SYNC_AUTH_LIMITER);
    for (const limiter of limiters) {
      if (limiter && !(await limiter.limit({ key: ip })).success) return errorResponse(c, rateLimited());
    }
    return next();
  };
}
