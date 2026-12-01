import { count } from "drizzle-orm";
import type { DB } from "../data/db";
import { getMeta, setMeta } from "../data/meta";
import { syncOversized, syncQuarantine } from "../db/schema";

/** Sync bookkeeping in the device-local `meta` table, so screens can read
 * it synchronously with useData. Secrets (tokens, keys) are never stored
 * here; they live in the platform keychain (see SecretStore). */

const K = {
  state: "sync_state",
  user: "sync_user",
  server: "sync_server",
  keyVersion: "sync_key_version",
  cursor: "sync_cursor",
  pushedHlc: "sync_pushed_hlc",
  pushAll: "sync_push_all",
  lastSyncAt: "sync_last_at",
  lastError: "sync_last_error",
  /** Before the quarantine: a running count. Only ever cleared now. */
  oldRejected: "sync_rejected",
  failingSince: "sync_failing_since",
  failures: "sync_failures",
  /** The compatibility signature; named for what it first held. */
  compatibility: "sync_currencies",
  oversizedScan: "sync_oversized_scan",
} as const;

/**
 * - `on`: signed in with the data key; syncing.
 * - `needs_key`: signed in, but the data key can't be opened with the
 *   password (after a password reset). Needs the recovery key, a device
 *   that still has the key, or starting over.
 * - `signed_out`: the server ended the session (e.g. a password reset on
 *   another device). Sign in again; local data is untouched.
 */
export type SyncState = "on" | "needs_key" | "signed_out";

export type SyncUser = { id: string; email: string };

export type SyncStatus = {
  state: SyncState | "off";
  user: SyncUser | null;
  server: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  /** Pulled changes that can't be applied here yet (quarantine.ts). */
  rejected: number;
  /** When the current run of failed syncs began, and how many failed in a
   * row; null and 0 after a sync that worked. */
  failingSince: string | null;
  failures: number;
};

export function getSyncStatus(db: DB): SyncStatus {
  const state = getMeta(db, K.state) as SyncState | null;
  const user = getMeta(db, K.user);
  return {
    state: state ?? "off",
    user: user ? (JSON.parse(user) as SyncUser) : null,
    server: getMeta(db, K.server),
    lastSyncAt: getMeta(db, K.lastSyncAt),
    lastError: getMeta(db, K.lastError),
    rejected: countQuarantined(db),
    failingSince: getMeta(db, K.failingSince),
    failures: Number(getMeta(db, K.failures) ?? 0),
  };
}

export function setSyncState(db: DB, state: SyncState | null) {
  setMeta(db, K.state, state);
}

export function getSyncUser(db: DB): SyncUser | null {
  return getSyncStatus(db).user;
}

/** How many pulled records are held in the quarantine (quarantine.ts).
 * Here rather than there so that reading the sync status (the backup
 * reminder does, in every build) doesn't load the sync crypto. */
export function countQuarantined(db: DB): number {
  return db.select({ n: count() }).from(syncQuarantine).get()?.n ?? 0;
}

function clearQuarantine(db: DB) {
  db.delete(syncQuarantine).run();
}

/** Pulls everything again from the start. The quarantine goes with the
 * cursor: whatever is still on the server comes back. */
function restartPull(db: DB) {
  setMeta(db, K.cursor, null);
  setMeta(db, K.oldRejected, null);
  clearQuarantine(db);
}

/** Signing in as `user`. A different account than last time starts from
 * an empty cursor. Either way every local row is offered to the server
 * once, so data made while offline (or under another account) is
 * uploaded; the server ignores what it already has. */
export function beginSession(db: DB, user: SyncUser, keyVersion: number) {
  db.transaction((tx) => {
    if (getSyncUser(tx)?.id !== user.id) {
      restartPull(tx);
      tx.delete(syncOversized).run();
    }
    setMeta(tx, K.user, JSON.stringify(user));
    setMeta(tx, K.keyVersion, String(keyVersion));
    setMeta(tx, K.pushAll, "1");
    setMeta(tx, K.lastError, null);
    setMeta(tx, K.failingSince, null);
    setMeta(tx, K.failures, null);
  });
}

/** Signed out on purpose: forget everything about the account. Local data
 * stays. */
export function clearSyncState(db: DB) {
  db.transaction((tx) => {
    for (const key of Object.values(K)) setMeta(tx, key, null);
    clearQuarantine(tx);
    tx.delete(syncOversized).run();
  });
}

/** The sync server's origin, chosen on the sign-in screen. */
export function getServer(db: DB): string | null {
  return getMeta(db, K.server);
}

export function setServer(db: DB, url: string) {
  setMeta(db, K.server, url.trim().replace(/\/+$/, ""));
}

export function getKeyVersion(db: DB): number {
  return Number(getMeta(db, K.keyVersion) ?? 0);
}

/** A new data key: everything is pulled again and re-pushed under it. */
export function setKeyVersion(db: DB, keyVersion: number, { resync }: { resync: boolean }) {
  db.transaction((tx) => {
    setMeta(tx, K.keyVersion, String(keyVersion));
    if (resync) {
      restartPull(tx);
      setMeta(tx, K.pushAll, "1");
    }
  });
}

/** What this build can read depends on its currencies and its sync rules.
 * When either changes (an app update), pull everything again, so records an
 * older build rejected are applied; what is already held is ignored.
 * `signature` identifies both. One transaction: if the new signature were
 * saved without the cursor's reset, a crash would skip the pull for good. */
export function repullIfCompatibilityChanged(db: DB, signature: string) {
  if (getMeta(db, K.compatibility) === signature) return;
  db.transaction((tx) => {
    restartPull(tx);
    setMeta(tx, K.compatibility, signature);
  });
}

/** Builds before `sync_oversized` forgot the rows that were too large to
 * push. Offers every row to the server once more, which finds them; the
 * server ignores what it already has. */
export function rescanForOversized(db: DB) {
  if (getMeta(db, K.oversizedScan) !== null) return;
  db.transaction((tx) => {
    setMeta(tx, K.pushAll, "1");
    setMeta(tx, K.oversizedScan, "1");
  });
}

export function getCursor(db: DB): number {
  return Number(getMeta(db, K.cursor) ?? 0);
}

export function setCursor(db: DB, cursor: number) {
  setMeta(db, K.cursor, String(cursor));
}

export function getPushMark(db: DB): { all: boolean; since: string | null } {
  return { all: getMeta(db, K.pushAll) === "1", since: getMeta(db, K.pushedHlc) };
}

/** Everything this device wrote up to `hlc` is on the server. */
export function setPushMark(db: DB, hlc: string | null) {
  setMeta(db, K.pushedHlc, hlc);
  setMeta(db, K.pushAll, null);
}

export function recordSyncResult(db: DB, result: { error: string | null; at?: string }) {
  const at = result.at ?? new Date().toISOString();
  if (result.error === null) {
    setMeta(db, K.lastSyncAt, at);
    setMeta(db, K.failingSince, null);
    setMeta(db, K.failures, null);
  } else {
    const { failingSince, failures } = getSyncStatus(db);
    setMeta(db, K.failingSince, failingSince ?? at);
    setMeta(db, K.failures, String(failures + 1));
  }
  setMeta(db, K.lastError, result.error);
}

/** Syncs failing for longer than this get a banner on Home. */
const FAILING_NOTICE_MS = 24 * 60 * 60 * 1000;

/** Why Home's sync-banner shows (docs/design, M05a/M05b), or null while
 * sync is off or working. Sync stops without the owner noticing when the
 * session ends or the data key is needed; that, or a day of failed syncs,
 * is worth saying on Home rather than only on the Sync screen. The words
 * are the screen's (i18n `syncBanner`). */
export type SyncNotice =
  | { kind: "signed_out" }
  | { kind: "needs_key" }
  | { kind: "failing"; lastSyncAt: string | null };

export function syncNotice(status: SyncStatus, now: number = Date.now()): SyncNotice | null {
  if (status.state === "signed_out") return { kind: "signed_out" };
  if (status.state === "needs_key") return { kind: "needs_key" };
  if (status.state !== "on" || !status.failingSince) return null;
  if (now - new Date(status.failingSince).getTime() < FAILING_NOTICE_MS) return null;
  return { kind: "failing", lastSyncAt: status.lastSyncAt };
}

/** While the app is in the foreground it pulls on a timer, so edits from
 * another device show up without leaving and returning. A run with nothing
 * new is one cheap pull. The timer slows down while nothing is happening:
 * every 5 s for 2 minutes after the last activity (opening the app, a
 * local edit, a sync that moved anything), then every 15 s, and every 30 s
 * after 10 minutes. */
export function pollDelay(idleMs: number): number {
  if (idleMs < 2 * 60_000) return 5_000;
  if (idleMs < 10 * 60_000) return 15_000;
  return 30_000;
}
