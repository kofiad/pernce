// SPDX-License-Identifier: AGPL-3.0-only
// Fails a Vercel production build while the database is missing a migration
// from drizzle/: the server reads columns and tables they add, so deploying
// first would break sync. Read-only; applying them stays a manual step
// (docs/deployment.md). Preview and local builds have no production
// database, so they skip it. First in vercel.json's buildCommand.
import { createClient } from "@libsql/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The tags of the migrations the database lacks. Like drizzle's migrator,
 * goes by the newest one applied. */
export async function missingMigrations(client, entries) {
  const { rows: tables } = await client.execute(
    "select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'",
  );
  if (tables.length === 0) return entries.map((e) => e.tag);
  const { rows } = await client.execute("select max(created_at) as newest from __drizzle_migrations");
  const newest = Number(rows[0]?.newest ?? 0);
  return entries.filter((e) => e.when > newest).map((e) => e.tag);
}

export const journalEntries = () =>
  JSON.parse(readFileSync(join(import.meta.dirname, "..", "drizzle", "meta", "_journal.json"), "utf8")).entries;

/** Null if the build may go on, else why not. */
export async function checkBuild(env, entries = journalEntries()) {
  if (env.VERCEL_ENV !== "production") return null;
  if (!env.DATABASE_URL) return "DATABASE_URL isn't available to the build, so its migrations can't be checked.";
  const client = createClient({ url: env.DATABASE_URL, authToken: env.DATABASE_AUTH_TOKEN || undefined });
  try {
    const missing = await missingMigrations(client, entries);
    return missing.length === 0
      ? null
      : `The production database is missing ${missing.join(", ")}. Run \`pnpm run db:migrate\` against it (docs/deployment.md), then redeploy.`;
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problem = await checkBuild(process.env);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
