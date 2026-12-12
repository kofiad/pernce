// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
// @ts-expect-error -- a plain Node script, run by Vercel's build
import { checkBuild, journalEntries } from "../scripts/check-migrations.mjs";

const web = join(import.meta.dirname, "..");
const databaseUrl = () => `file:${join(mkdtempSync(join(tmpdir(), "pernce-migrations-")), "test.db")}`;

test("a production build needs every migration applied", async () => {
  const url = databaseUrl();
  const env = { VERCEL_ENV: "production", DATABASE_URL: url };
  const entries = journalEntries();
  assert.match(await checkBuild(env), /missing 0000_init, /, "an empty database");

  const client = createClient({ url });
  await migrate(drizzle(client), { migrationsFolder: join(web, "drizzle") });
  client.close();
  assert.equal(await checkBuild(env), null);

  const next = { tag: "9999_next", when: entries.at(-1).when + 1 };
  assert.match(await checkBuild(env, [...entries, next]), /missing 9999_next\./);
});

test("a production build without the database settings fails; other builds skip the check", async () => {
  assert.match(await checkBuild({ VERCEL_ENV: "production" }), /DATABASE_URL/);
  assert.equal(await checkBuild({ VERCEL_ENV: "preview" }), null);
  assert.equal(await checkBuild({}), null);
});

test("Vercel runs the check before it builds anything", () => {
  const { buildCommand } = JSON.parse(readFileSync(join(web, "vercel.json"), "utf8"));
  assert.ok(buildCommand.startsWith("node scripts/check-migrations.mjs && "));
});
