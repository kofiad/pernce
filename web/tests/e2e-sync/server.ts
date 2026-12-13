// SPDX-License-Identifier: AGPL-3.0-only
import { serve } from "@hono/node-server";
import { createClient } from "@libsql/client";
import type { MiddlewareHandler } from "hono";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { createApp } from "../../src/create-app";
import { pruneSync } from "../../src/cron";
import * as schema from "../../src/db/schema";
import { createSyncContext, type SyncEnv } from "../../src/sync/context";
import { webAppFiles } from "../../src/web-app-files";

/** The server for the sync end-to-end browser test (tests/e2e-sync): the
 * real Hono app on an in-memory libSQL database, serving the personal web
 * build from `public-e2e/`, with a mailer that keeps the latest emailed
 * code so the test can read it. Nothing here is built into production; the
 * `/__e2e__/*` route exists only in this file. Run it on PORT 3010 (the
 * value baked into the e2e build's SYNC_URL). */

const dir = import.meta.dirname;
const port = Number(process.env.PORT ?? 3010);

// The token-signing key: createSyncContext reads it from here, and the auth
// check (requireDevice) reads the same env per request, so they must agree.
const env: SyncEnv & Record<string, string> = {
  ...(process.env as Record<string, string>),
  SESSION_SECRET: process.env.SESSION_SECRET ?? "e2e-sync-session-secret-0123456789",
};

const client = createClient({ url: ":memory:" });
const db = drizzle(client, { schema });
await migrate(db, { migrationsFolder: join(dir, "..", "..", "drizzle") });

/** email -> the last 6-digit code sent to it. */
const codes = new Map<string, string>();

const ctx = createSyncContext(env, db);
// Record codes instead of emailing them; the test reads them back.
ctx.mail = async (_to, message) => {
  const code = /\b(\d{6})\b/.exec(message.text ?? "")?.[1];
  if (code) codes.set(_to, code);
};

/** Test-only: the latest code emailed to `email` (stands in for the inbox).
 * Placed before the static-file handlers so the SPA fallback doesn't eat it. */
const lastCodeRoute: MiddlewareHandler = async (c, next) => {
  if (c.req.path === "/__e2e__/last-code") return c.json({ code: codes.get(c.req.query("email") ?? "") ?? null });
  await next();
};

/** Test-only: the relay 31 days on, for every account. What it holds is
 * made that old, then the real daily prune deletes it. */
const expireRoute: MiddlewareHandler = async (c, next) => {
  if (c.req.path !== "/__e2e__/expire") return next();
  await db.update(schema.syncBatches).set({ createdAt: new Date(Date.now() - 31 * 24 * 3_600_000) });
  return c.json(await pruneSync(ctx));
};

let requests = 0;
const app = createApp({
  createContext: () => ctx,
  // Every request from its own address: the specs together sign up more often
  // than the per-address limits allow (those have their own tests, web/test).
  clientIp: () => `e2e-${requests++}`,
  staticFiles: [lastCodeRoute, expireRoute, ...webAppFiles([join(dir, "..", "..", "public-e2e")])],
});

serve({ fetch: (request) => app.fetch(request, env), port }, (info) => {
  console.log(`e2e-sync server on http://localhost:${info.port}`);
});
