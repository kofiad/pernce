// SPDX-License-Identifier: AGPL-3.0-only
import type { DbClient } from "../db/batch";
import { smtpMailer, type MailEnv, type Mailer } from "./email";
import { expoPusher, type PushEnv, type Pusher } from "./push";

export type SyncConfig = {
  /** Sign-ups stop once this many accounts exist. */
  maxUsers: number;
  /** Bytes of kept batches and handoffs each account may hold. */
  quotaBytes: number;
  /** SYNC_PUBLIC_ORIGIN, the audience devices sign auth requests for
   * (docs/sync-v2-plan.md 4.3). Null: the request's own origin. */
  publicOrigin: string | null;
  /** SESSION_SECRET, the root of the token-signing and code keys
   * (src/sync/tokens.ts). Empty when unset: using it then throws. */
  sessionSecret: string;
  /** SYNC_START_OVER_DELAY_MS: the cancellable delay before a start over
   * runs (D6, 4.7). 0 (the default) means it runs at once, which is right
   * for the single-user personal instance; the public relay sets it (e.g.
   * 72 h) so any linked device can cancel a start over the email code
   * alone would otherwise trigger. */
  startOverDelayMs: number;
};

/** What the sync services touch outside themselves. Each host builds one
 * per request from its environment (createSyncContext); scripts/ and test/
 * pass in-memory libSQL or local D1, a mailer that records codes, and a
 * fake clock. */
export type SyncContext = {
  db: DbClient;
  mail: Mailer;
  /** Silently wakes devices after a batch is stored (#32, src/sync/push.ts). */
  push: Pusher;
  now: () => number;
  config: SyncConfig;
};

/** The settings the sync context reads; Node's process.env fits, and so
 * do a Worker's bindings. */
export type SyncEnv = MailEnv &
  PushEnv & {
    SESSION_SECRET?: string;
    SYNC_MAX_USERS?: string;
    SYNC_QUOTA_BYTES?: string;
    SYNC_PUBLIC_ORIGIN?: string;
    SYNC_START_OVER_DELAY_MS?: string;
  };

function envInt(env: SyncEnv, name: "SYNC_MAX_USERS" | "SYNC_QUOTA_BYTES" | "SYNC_START_OVER_DELAY_MS", fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a whole number, got "${raw}"`);
  return n;
}

export function createSyncContext(env: SyncEnv, db: DbClient): SyncContext {
  return {
    db,
    mail: smtpMailer(env),
    push: expoPusher(env),
    now: Date.now,
    config: {
      maxUsers: envInt(env, "SYNC_MAX_USERS", 100),
      quotaBytes: envInt(env, "SYNC_QUOTA_BYTES", 64 * 1024 * 1024),
      publicOrigin: env.SYNC_PUBLIC_ORIGIN?.replace(/\/$/, "") || null,
      sessionSecret: env.SESSION_SECRET ?? "",
      startOverDelayMs: envInt(env, "SYNC_START_OVER_DELAY_MS", 0),
    },
  };
}
