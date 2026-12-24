// SPDX-License-Identifier: AGPL-3.0-only
import { sqliteTable, text, integer, uniqueIndex, index, primaryKey } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

/** SQLite schema for the server: shared reference data (currencies and the
 * FX rates the daily cron refreshes) and the sync store, which only ever
 * holds ciphertext. People's money lives in the app (mobile/, also the web
 * app), never here in plaintext.
 *
 * Runs on D1 (api.pernce.com) and on libSQL (local development and tests):
 *
 * - Dates are INTEGER milliseconds; ids are UUIDs made in JS
 *   (crypto.randomUUID works on Node and Workers).
 * - Exchange rates are TEXT decimals, read with Number().
 * - D1 has no interactive transactions, so multi-row writes go through
 *   `db.batch()` (src/db/batch.ts), never `db.transaction()`. Don't rely on
 *   ON DELETE CASCADE either: libSQL over HTTP doesn't turn foreign key
 *   enforcement on, so deletes remove child rows explicitly. */

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date());

/** Currencies the FX cron tracks. Seeded once (scripts/seed.ts). */
export const currencies = sqliteTable("currencies", {
  code: text("code").primaryKey(), // ISO 4217, e.g. "USD"
  name: text("name").notNull(),
  symbol: text("symbol").notNull(),
});

/** Cached FX rates, one row per currency, always relative to 1 unit -> USD.
 * Refreshed by the daily cron; served to the apps by /api/fx. */
export const exchangeRates = sqliteTable("exchange_rates", {
  currency: text("currency")
    .primaryKey()
    .references(() => currencies.code),
  rateToUsd: text("rate_to_usd").notNull(),
  source: text("source").notNull().default("manual"), // "manual" | "fawazahmed0"
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// ---------------------------------------------------------------------------
// Sync v2 relay (docs/sync-v2-plan.md, section 5). Accounts have their own
// devices and tokens, and the server only ever holds ciphertext, public
// keys and signed lists for them. Binary values are stored as base64 text.

export const EMAIL_CODE_PURPOSES = ["verify", "recover", "start_over"] as const;

/** A sync account. Exists only once its email is verified (4.2). */
export const syncAccounts = sqliteTable(
  "sync_accounts",
  {
    id: id(),
    email: text("email").notNull(),
    /** Ed25519 public key of the current key version (accountSign) */
    accountPublicKey: text("account_public_key").notNull(),
    keyVersion: integer("key_version").notNull(),
    keyCreatedAt: integer("key_created_at", { mode: "timestamp_ms" }).notNull(),
    /** the exact signed listBytes and their signature */
    deviceList: text("device_list").notNull(),
    deviceListSig: text("device_list_sig").notNull(),
    listVersion: integer("list_version").notNull(),
    needsRotation: integer("needs_rotation", { mode: "boolean" }).notNull().default(false),
    /** c || HMAC(recoveryAuth, c) (4.1) */
    wrappedRecovery: text("wrapped_recovery").notNull(),
    /** last batch seq handed out; batches commit in seq order (relay.ts) */
    seq: integer("seq").notNull().default(0),
    /** highest seq the daily prune deleted; a pull from below gets cursor_expired */
    prunedSeq: integer("pruned_seq").notNull().default(0),
    /** bytes of kept batches and handoff chunks */
    storageBytes: integer("storage_bytes").notNull().default(0),
    recoverTokenHash: text("recover_token_hash"),
    recoverExpiresAt: integer("recover_expires_at", { mode: "timestamp_ms" }),
    resetAt: integer("reset_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("sync_accounts_email_idx").on(t.email)],
);

/** One row per device in the account's current list, rewritten from the
 * signed list on every change. Ids are made by the device and unique
 * across all accounts. */
export const syncDevices = sqliteTable(
  "sync_devices",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => syncAccounts.id),
    signPublicKey: text("sign_public_key").notNull(),
    /** the current two-part envelope (4.1) */
    envelopeData: text("envelope_data").notNull(),
    envelopeSeed: text("envelope_seed").notNull(),
    /** Expo push token (#32): used to silently wake this device after
     * another device stores a batch. Null if the device hasn't registered
     * one (the web, or push not granted); cleared when Expo reports it
     * stale. Not part of the signed device list: it's mutable per-device
     * metadata the server keeps on its own. */
    pushToken: text("push_token"),
    headKeyVersion: integer("head_key_version"),
    headChain: text("head_chain"),
    /** the relay seq the head report's state digest is at (4.12) */
    headAppliedSeq: integer("head_applied_seq"),
    /** base64 of the 128-byte state digest (core syncDigest.ts) */
    headDigest: text("head_digest"),
    headSig: text("head_sig"),
    /** ms of the last accepted auth signature; a new one must be higher */
    lastAuthTs: integer("last_auth_ts").notNull().default(0),
    /** written at most hourly */
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    idleNotifiedAt: integer("idle_notified_at", { mode: "timestamp_ms" }),
    handoffRequestedAt: integer("handoff_requested_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [index("sync_devices_account_idx").on(t.accountId)],
);

/** Device ids a start over deleted, so they get account_reset rather than
 * device_removed. Pruned after 90 days. */
export const syncResetDevices = sqliteTable("sync_reset_devices", {
  deviceId: text("device_id").primaryKey(),
  accountId: text("account_id").notNull(),
  resetAt: integer("reset_at", { mode: "timestamp_ms" }).notNull(),
});

/** Signed key transitions, exact bytes (4.1). Deleted by a start over. */
export const syncKeyTransitions = sqliteTable(
  "sync_key_transitions",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => syncAccounts.id),
    toVersion: integer("to_version").notNull(),
    transitionBytes: text("transition_bytes").notNull(),
    sig: text("sig").notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.toVersion] })],
);

/** A link in progress (4.4): a new device's request (mode 1) or a linked
 * device's offer (mode 2). Expired rows are ignored and pruned. */
export const syncLinks = sqliteTable("sync_links", {
  /** base64url of the 16-byte linkId */
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["request", "offer"] }).notNull(),
  /** the offering account, or the approving one once approved */
  accountId: text("account_id"),
  pollTokenHash: text("poll_token_hash"),
  /** JSON of the LinkRequestWire */
  request: text("request"),
  mac: text("mac"),
  approvedAt: integer("approved_at", { mode: "timestamp_ms" }),
  /** JSON of what the new device needs after approval */
  approval: text("approval"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

/** Sealed batches (4.10), kept 30 days. */
export const syncBatches = sqliteTable(
  "sync_batches",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => syncAccounts.id),
    seq: integer("seq").notNull(),
    keyVersion: integer("key_version").notNull(),
    deviceId: text("device_id").notNull(),
    ciphertext: text("ciphertext").notNull(),
    /** bytes of the ciphertext */
    size: integer("size").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.seq] }), index("sync_batches_created_idx").on(t.createdAt)],
);

/** A snapshot from one device to another (4.11). */
export const syncHandoffs = sqliteTable(
  "sync_handoffs",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => syncAccounts.id),
    targetDeviceId: text("target_device_id").notNull(),
    sourceDeviceId: text("source_device_id").notNull(),
    keyVersion: integer("key_version").notNull(),
    sealedDesc: text("sealed_desc").notNull(),
    size: integer("size").notNull(),
    chunks: integer("chunks").notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    /** 10 minutes until completed, then 7 days */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("sync_handoffs_account_idx").on(t.accountId), index("sync_handoffs_target_idx").on(t.targetDeviceId)],
);

export const syncHandoffChunks = sqliteTable(
  "sync_handoff_chunks",
  {
    handoffId: text("handoff_id")
      .notNull()
      .references(() => syncHandoffs.id),
    n: integer("n").notNull(),
    data: text("data").notNull(),
    size: integer("size").notNull(),
  },
  (t) => [primaryKey({ columns: [t.handoffId, t.n] })],
);

/** The one live emailed code per email and purpose, as an HMAC; dies after
 * 15 minutes. `attempts` counts guesses since `attempts_since` across every
 * code sent in that window, so asking for a new code doesn't buy more
 * guesses (src/sync/accounts.ts). Keyed by email, because accounts only
 * exist once verified. */
export const emailCodes = sqliteTable(
  "email_codes",
  {
    email: text("email").notNull(),
    purpose: text("purpose", { enum: EMAIL_CODE_PURPOSES }).notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    attemptsSince: integer("attempts_since", { mode: "timestamp_ms" }).notNull().default(sql`0`),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.email, t.purpose] })],
);

/** A start over waiting out its cancellable delay (D6, 4.7). At most one
 * per account (the account id is the key): a fresh request replaces it and
 * resets the timer. It holds the whole new-account material the finalize
 * will install, so the daily cron can run it even if the requesting device
 * never returns. Any linked device can cancel it (deleting the row) until
 * `startOverAt`. Built only where `SYNC_START_OVER_DELAY_MS` is set; with
 * no delay a start over never lands here and runs at once. */
export const syncPendingStartOver = sqliteTable("sync_pending_start_over", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => syncAccounts.id),
  /** the new account's Ed25519 public key; finalize is signed by its seed */
  accountPublicKey: text("account_public_key").notNull(),
  keyVersion: integer("key_version").notNull(),
  deviceList: text("device_list").notNull(),
  deviceListSig: text("device_list_sig").notNull(),
  wrappedRecovery: text("wrapped_recovery").notNull(),
  deviceId: text("device_id").notNull(),
  envelopeData: text("envelope_data").notNull(),
  envelopeSeed: text("envelope_seed").notNull(),
  /** ms, when the delay elapses and the start over may run */
  startOverAt: integer("start_over_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: createdAt(),
});

export type SyncAccount = typeof syncAccounts.$inferSelect;
export type SyncDevice = typeof syncDevices.$inferSelect;
export type SyncPendingStartOver = typeof syncPendingStartOver.$inferSelect;

export type ExchangeRate = typeof exchangeRates.$inferSelect;
export type Currency = typeof currencies.$inferSelect;
