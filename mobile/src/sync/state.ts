// SPDX-License-Identifier: AGPL-3.0-only
import type { DB } from "../data/db";
import { getMeta, setMeta } from "../data/meta";
import { syncQuarantine } from "../db/schema";

/** The sync bookkeeping the outbox and the screens share with sync v2, in
 * the device-local `meta` table, and the one-time cleanup of what sync v1
 * (the password version) left behind. */

const K = {
  server: "sync_server",
  pushedHlc: "sync_pushed_hlc",
  pushAll: "sync_push_all",
} as const;

/** The sync server, when the build didn't set one (SYNC_URL). */
export function getServer(db: DB): string | null {
  return getMeta(db, K.server);
}

export function setServer(db: DB, url: string) {
  setMeta(db, K.server, url.trim().replace(/\/+$/, ""));
}

export function getPushMark(db: DB): { all: boolean; since: string | null } {
  return { all: getMeta(db, K.pushAll) === "1", since: getMeta(db, K.pushedHlc) };
}

/** Everything this device wrote up to `hlc` is queued for the relay. */
export function setPushMark(db: DB, hlc: string | null) {
  setMeta(db, K.pushedHlc, hlc);
  setMeta(db, K.pushAll, null);
}

/** What sync v1 kept in `meta`. */
const V1_KEYS = [
  "sync_state",
  "sync_user",
  "sync_key_version",
  "sync_cursor",
  "sync_last_at",
  "sync_last_error",
  "sync_rejected",
  "sync_failing_since",
  "sync_failures",
  "sync_currencies",
  "sync_oversized_scan",
];

/** Upgrading from sync v1 (docs/sync-v2-plan.md section 8, step 5): forget
 * its account and keys, and queue every local row, so edits that never
 * reached the old server aren't lost when this device links to a v2
 * account. Local data stays. True if there was anything to clear. */
export function clearV1SyncState(db: DB): boolean {
  if (getMeta(db, "sync_state") === null && getMeta(db, "sync_user") === null) return false;
  db.transaction((tx) => {
    for (const key of V1_KEYS) setMeta(tx, key, null);
    tx.delete(syncQuarantine).run();
    setMeta(tx, K.pushAll, "1");
  });
  return true;
}
