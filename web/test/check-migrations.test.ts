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

test("0008 clears every sync account (v1 head reports and transitions aren't accepted) and marks its devices reset", async () => {
  const client = createClient({ url: databaseUrl() });
  const entries: { tag: string }[] = journalEntries();
  const statements = (tag: string) =>
    readFileSync(join(web, "drizzle", `${tag}.sql`), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
  const upTo = entries.findIndex((e) => e.tag === "0008_sync_state_digest");
  assert.ok(upTo > 0);
  for (const e of entries.slice(0, upTo)) for (const s of statements(e.tag)) await client.execute(s);
  const now = Date.now();
  await client.execute({
    sql: "INSERT INTO sync_accounts (id, email, account_public_key, key_version, key_created_at, device_list, device_list_sig, list_version, wrapped_recovery, created_at) VALUES ('acc', 'a@example.com', 'k', 1, ?, 'l', 's', 1, 'w', ?)",
    args: [now, now],
  });
  await client.execute({
    sql: "INSERT INTO sync_devices (id, account_id, sign_public_key, envelope_data, envelope_seed, created_at) VALUES ('dev', 'acc', 'k', 'd', 's', ?)",
    args: [now],
  });
  await client.execute({ sql: "INSERT INTO sync_batches (account_id, seq, key_version, device_id, ciphertext, size, created_at) VALUES ('acc', 1, 1, 'dev', 'c', 1, ?)", args: [now] });
  await client.execute({ sql: "INSERT INTO sync_key_transitions (account_id, to_version, transition_bytes, sig) VALUES ('acc', 2, 't', 's')", args: [] });

  for (const s of statements("0008_sync_state_digest")) await client.execute(s);

  for (const table of ["sync_accounts", "sync_devices", "sync_batches", "sync_key_transitions", "sync_handoffs", "sync_handoff_chunks", "sync_links"]) {
    assert.equal((await client.execute(`SELECT count(*) AS n FROM ${table}`)).rows[0].n, 0, table);
  }
  const reset = (await client.execute("SELECT device_id, account_id, reset_at FROM sync_reset_devices")).rows;
  assert.equal(reset.length, 1);
  assert.equal(reset[0].device_id, "dev");
  assert.ok(Math.abs(Number(reset[0].reset_at) - now) < 60_000, String(reset[0].reset_at));
  client.close();
});
