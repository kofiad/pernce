// SPDX-License-Identifier: AGPL-3.0-only
import type { Context } from "hono";
import { readEnv } from "../env";
import { z } from "zod";
import { and, eq, lt, isNull, or } from "drizzle-orm";
import type { SyncV2Error } from "@pernce/core/syncWire";
import { syncDevices } from "../db/schema";
import type { HonoEnv } from "../types";
import { missingDevice } from "./accounts";
import { SyncHttpError, unauthorized } from "./errors";
import { bearerToken, verifyAccessToken, type AccessClaims } from "./tokens";

type C = Context<HonoEnv>;

/** Wraps a sync route handler: a plain return value becomes a 200 JSON
 * body, a SyncHttpError becomes `{ error, message }` with its status, and
 * anything else is logged and reported as a bare 500. */
export function syncRoute(handler: (c: C) => Promise<unknown>) {
  return async (c: C) => {
    try {
      const result = await handler(c);
      return result instanceof Response ? result : c.json((result ?? { ok: true }) as object);
    } catch (err) {
      if (err instanceof SyncHttpError) return errorResponse(c, err);
      console.error(`Sync request ${c.req.method} ${c.req.path} failed:`, err);
      return c.json({ error: "internal", message: "Something went wrong on the server." } satisfies SyncV2Error, 500);
    }
  };
}

export function errorResponse(c: C, err: SyncHttpError) {
  return c.json({ ...err.extra, error: err.code, message: err.message } satisfies SyncV2Error, err.status as 400);
}

export async function readBody<S extends z.ZodType>(c: C, schema: S): Promise<z.output<S>> {
  let json: unknown;
  try {
    json = await c.req.json();
  } catch {
    throw new SyncHttpError(400, "bad_request", "Send a JSON body.");
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new SyncHttpError(400, "bad_request", z.prettifyError(parsed.error));
  return parsed.data;
}

export function readQuery<S extends z.ZodType>(c: C, schema: S): z.output<S> {
  const parsed = schema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!parsed.success) throw new SyncHttpError(400, "bad_request", z.prettifyError(parsed.error));
  return parsed.data;
}

const LAST_SEEN_EVERY_MS = 60 * 60 * 1000;

/** The account and device behind `Authorization: Bearer <access token>`.
 * Every request also checks that the device is still in the account, so a
 * removal takes effect at once (403 device_removed or account_reset), and
 * `last_seen_at` is written at most hourly, so syncing doesn't cost a write
 * per request (docs/sync-v2-plan.md 4.3). */
export async function requireDevice(c: C): Promise<AccessClaims> {
  const ctx = c.var.getCtx();
  const claims = await verifyAccessToken(readEnv(c).SESSION_SECRET, bearerToken(c.req.header("authorization") ?? null), ctx.now());
  if (!claims) throw unauthorized();
  const [device] = await ctx.db
    .select({ accountId: syncDevices.accountId, lastSeenAt: syncDevices.lastSeenAt })
    .from(syncDevices)
    .where(eq(syncDevices.id, claims.deviceId))
    .limit(1);
  if (!device || device.accountId !== claims.accountId) return missingDevice(ctx, claims.deviceId);
  const now = ctx.now();
  if (!device.lastSeenAt || now - device.lastSeenAt.getTime() > LAST_SEEN_EVERY_MS) {
    const stale = new Date(now - LAST_SEEN_EVERY_MS);
    await ctx.db
      .update(syncDevices)
      .set({ lastSeenAt: new Date(now), idleNotifiedAt: null })
      .where(and(eq(syncDevices.id, claims.deviceId), or(isNull(syncDevices.lastSeenAt), lt(syncDevices.lastSeenAt, stale))));
  }
  return claims;
}

/** Where the client's address comes from depends on the host: it must be a
 * header the platform sets itself, overwriting anything the client sent,
 * or the sign-up limit can be dodged by sending a fresh fake address. */
export type ClientIp = (headers: Headers) => string;

/** The Node server: the headers a reverse proxy in front of it sets (it must
 * overwrite them). Local development has no proxy. */
export const proxyClientIp: ClientIp = (headers) =>
  headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";

/** Cloudflare sets CF-Connecting-IP itself. X-Forwarded-For is not used:
 * Cloudflare keeps what the client sent at its start. */
export const cloudflareClientIp: ClientIp = (headers) => headers.get("cf-connecting-ip") ?? "unknown";
