// SPDX-License-Identifier: AGPL-3.0-only
import { serve } from "@hono/node-server";
import { createApp } from "./create-app";
import { libsqlFromEnv } from "./db/libsql";
import { createSyncContext } from "./sync/context";

/** The local server (`pnpm run dev`, `pnpm start`): the API on libSQL
 * (`file:local.db`). The web app comes from its own dev server. Loads .env.local, then .env. */
for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // no such file
  }
}

const server = createApp({
  createContext: (env) => createSyncContext(env, libsqlFromEnv(env)),
});

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: (request) => server.fetch(request, process.env), port }, (info) => {
  console.log(`Pernce server on http://localhost:${info.port} (API at /api)`);
});
