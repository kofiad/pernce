// SPDX-License-Identifier: AGPL-3.0-only
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Local SQLite schema, for an offline, sync-ready device database
 * (docs/sync.md; mobile/README.md, "Data rules"):
 *
 * - Primary keys are UUIDs generated on the device.
 * - Money is INTEGER minor units in the row's own currency's precision
 *   (core `toMinor`/`fromMinor`); never REAL. Exchange rates are TEXT.
 * - Account balances are never stored: balance = opening_balance + the sum
 *   of core `balanceDeltas()` over the account's non-deleted transactions.
 * - Every user-data row has `updated_at` (an HLC string from core, sorts
 *   with a plain compare) and a `deleted` tombstone flag. Every read filters
 *   `deleted = 0`; see src/data/.
 * - No user_id columns: the database is one person's.
 *
 * After changing this file run `pnpm run db:generate` and commit the new
 * migration in drizzle/ plus the regenerated src/db/migrations.ts. */

const syncColumns = {
  id: text("id").primaryKey(),
  createdAt: text("created_at").notNull(),
  /** HLC timestamp of the last write (core hlc.ts). */
  updatedAt: text("updated_at").notNull(),
  deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
};

/** One row: the person using this device. Mirrors the web `users` row's
 * name and base currency (no email/password; sign-in is a phase 3-4
 * concern). */
export const profile = sqliteTable("profile", {
  ...syncColumns,
  name: text("name").notNull().default(""),
  baseCurrency: text("base_currency").notNull().default("USD"),
  /** The avatar: a color token or "#rrggbb", and an icon (null: initials). */
  color: text("color").notNull().default("primary"),
  icon: text("icon"),
});

export const accounts = sqliteTable("accounts", {
  ...syncColumns,
  name: text("name").notNull(),
  type: text("type", { enum: ["bank", "mobile_money", "investment", "cash", "other"] }).notNull(),
  institution: text("institution"),
  currency: text("currency").notNull(),
  /** A color token or a custom "#rrggbb". */
  color: text("color").notNull().default("primary"),
  /** Null: the avatar shows the name's initials. */
  icon: text("icon"),
  /** Minor units; may be negative. The balance is derived from this plus
   * the ledger, never stored. */
  openingBalance: integer("opening_balance").notNull().default(0),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
});

/** Per-user and editable (scope decision 2), seeded from core
 * DEFAULT_CATEGORIES with fresh UUIDs on first run. */
export const categories = sqliteTable(
  "categories",
  {
    ...syncColumns,
    name: text("name").notNull(),
    kind: text("kind", { enum: ["income", "expense"] }).notNull(),
    color: text("color").notNull(),
    icon: text("icon").notNull().default("more"),
    /** Expense categories only; null for income. */
    spendingType: text("spending_type", { enum: ["essential", "discretionary"] }),
    sortOrder: integer("sort_order").notNull().default(0),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [index("categories_sort_idx").on(t.kind, t.sortOrder)],
);

export const transactions = sqliteTable(
  "transactions",
  {
    ...syncColumns,
    accountId: text("account_id").notNull(),
    categoryId: text("category_id"),
    /** Transfers: the account money moved into. Null otherwise. */
    transferAccountId: text("transfer_account_id"),
    type: text("type", { enum: ["income", "expense", "transfer"] }).notNull(),
    /** Minor units of `currency`, always positive. For a transfer, what left
     * the source excluding `fee`. */
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    /** Transfers: minor units of `transfer_currency` the destination got. */
    transferAmount: integer("transfer_amount"),
    transferCurrency: text("transfer_currency"),
    /** Cross-currency transfers: 1 `currency` = this many
     * `transfer_currency`, as a decimal string. */
    exchangeRate: text("exchange_rate"),
    /** Transfers: minor units of `currency`, debited on top of `amount`. */
    fee: integer("fee").notNull().default(0),
    note: text("note"),
    /** "YYYY-MM-DD", local calendar date. */
    occurredAt: text("occurred_at").notNull(),
  },
  (t) => [
    index("transactions_occurred_idx").on(t.occurredAt),
    index("transactions_account_idx").on(t.accountId),
    index("transactions_transfer_account_idx").on(t.transferAccountId),
    index("transactions_category_idx").on(t.categoryId),
  ],
);

export const budgets = sqliteTable(
  "budgets",
  {
    ...syncColumns,
    categoryId: text("category_id").notNull(),
    /** First of the month it applies to, "YYYY-MM-01". */
    period: text("period").notNull(),
    /** Minor units of `currency`. */
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    /** The budget's own look; null uses its category's color / icon. */
    color: text("color"),
    icon: text("icon"),
  },
  // One live budget per category and month. Partial, so a deleted budget's
  // tombstone doesn't block setting a new one.
  (t) => [uniqueIndex("budgets_category_period_idx").on(t.categoryId, t.period).where(sql`deleted = 0`)],
);

/** Fetched market rates: 1 unit of `currency` = `rate_to_usd` USD. Not user
 * data (every device fetches the same public numbers), so not synced and
 * no HLC/tombstone. */
export const fxRates = sqliteTable("fx_rates", {
  currency: text("currency").primaryKey(),
  rateToUsd: text("rate_to_usd").notNull(),
  source: text("source").notNull(),
  fetchedAt: text("fetched_at").notNull(),
});

/** Past market rates, for the rate dates in core fx.ts and the currencies in
 * use (src/data/rateHistory.ts): 1 unit of `currency` on `date` =
 * `rate_to_usd` USD. No row: not downloaded yet. Null: there is none for
 * that date. Public numbers that can be downloaded again, so never synced
 * or backed up. */
export const fxHistory = sqliteTable(
  "fx_history",
  {
    /** "YYYY-MM-DD" */
    date: text("date").notNull(),
    currency: text("currency").notNull(),
    rateToUsd: text("rate_to_usd"),
    source: text("source"),
  },
  (t) => [primaryKey({ columns: [t.currency, t.date] })],
);

/** The user's hand-set rates; these win over fx_rates. User data, so they
 * sync like everything else (the `rate_override` collection in §5.1). */
export const rateOverrides = sqliteTable(
  "rate_overrides",
  {
    ...syncColumns,
    currency: text("currency").notNull(),
    rateToUsd: text("rate_to_usd").notNull(),
  },
  (t) => [uniqueIndex("rate_overrides_currency_idx").on(t.currency).where(sql`deleted = 0`)],
);

/** Pulled records this device couldn't apply (they didn't decrypt, or broke
 * a rule here), kept to try again: the pull cursor is already past them
 * (src/sync/quarantine.ts). Device-local; never synced or backed up. */
export const syncQuarantine = sqliteTable("sync_quarantine", {
  /** The record's id. Only its newest rejected write is kept. */
  id: text("id").primaryKey(),
  collection: text("collection").notNull(),
  hlc: text("hlc").notNull(),
  keyVersion: integer("key_version").notNull(),
  /** Still encrypted, as pulled. */
  ciphertext: text("ciphertext"),
  reason: text("reason").notNull(),
});

/** Rows too large to push, which the push mark is already past
 * (src/sync/outbox.ts). Device-local; never synced or backed up. */
export const syncOversized = sqliteTable("sync_oversized", {
  id: text("id").primaryKey(),
  collection: text("collection").notNull(),
});

/** Sync v2: batches this device has queued but the relay hasn't
 * confirmed yet (src/sync/v2/outbox.ts), as their exact plaintext, so a
 * retry sends the same batch (same deviceSeq, same hash) under whatever key
 * is current. Device-local; never synced or backed up. */
export const syncOutboxBatches = sqliteTable("sync_outbox_batches", {
  deviceSeq: integer("device_seq").primaryKey(),
  /** base64 of the batch plaintext (core syncBatch.ts) */
  plaintext: text("plaintext").notNull(),
});

/** Sync v2: pulled records that decrypted but broke a rule here, kept to
 * try again (the cursor is already past their batch). Their payload is
 * plaintext, like the rest of the local database. Device-local. */
export const syncRelayQuarantine = sqliteTable("sync_relay_quarantine", {
  id: text("id").primaryKey(),
  collection: text("collection").notNull(),
  hlc: text("hlc").notNull(),
  deleted: integer("deleted", { mode: "boolean" }).notNull(),
  /** the record's JSON payload; empty for a tombstone */
  payload: text("payload").notNull(),
  reason: text("reason").notNull(),
});

/** Sync v2: the stream state (docs/sync-v2-plan.md 4.12), the last-writer-
 * wins winner of every row in the relay's batch stream up to the pull
 * cursor, kept apart from the rows themselves (local edits and collision
 * settling change those first). Its digest (core syncDigest.ts) is what
 * head reports and rotations commit to. Device-local; never synced or
 * backed up. */
export const syncStreamState = sqliteTable(
  "sync_stream_state",
  {
    collection: text("collection").notNull(),
    id: text("id").notNull(),
    hlc: text("hlc").notNull(),
    keyVersion: integer("key_version").notNull(),
    deleted: integer("deleted", { mode: "boolean" }).notNull(),
    /** base64 SHA-256 of the record's payload */
    payloadHash: text("payload_hash").notNull(),
  },
  (t) => [primaryKey({ columns: [t.collection, t.id] })],
);

/** Device-local key/value settings that never sync: this device's HLC node
 * id and last timestamp, app lock preference, onboarding state. */
export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export type Profile = typeof profile.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
export type RateOverride = typeof rateOverrides.$inferSelect;
