// SPDX-License-Identifier: AGPL-3.0-only
import { asc, count, eq } from "drizzle-orm";
import { fromBase64, toBase64 } from "@pernce/core";
import type { DB } from "../../data/db";
import { getMeta, setMeta } from "../../data/meta";
import { syncOutboxBatches, syncRelayQuarantine, syncStreamState } from "../../db/schema";

/** What the v2 client keeps on the device (docs/sync-v2-plan.md 4.1, 4.5,
 * 4.10), in the device-local `meta` table so screens can read it
 * synchronously. Secrets live in the platform keychain (secrets.ts); what
 * is here is either public, or sealed under the bundle key (the bundle and
 * the seed part of the envelope).
 *
 * The trust state is what the device has accepted and won't go back on:
 * the account key of its current version, the chain head of every version
 * it accepted, every device it has seen in an accepted list, and the
 * highest list and key versions. Only linking again after `account_reset`
 * clears it. */

export type V2State =
  /** linked and syncing */
  | "on"
  /** this device was logged out from another device */
  | "removed"
  /** the account was started over; link again */
  | "account_reset"
  /** the server sent keys, a list or a record that doesn't check out */
  | "keys_untrusted"
  /** the device list is older than 35 days: a foreground device must rotate */
  | "keys_expired"
  /** the device's keys are gone (a restore, a cleared keychain) */
  | "needs_link";

export type V2Account = { accountId: string; email: string; deviceId: string; server: string };

export type Trust = {
  /** base64 of the current version's account public key */
  accountPub: string;
  keyVersion: number;
  listVersion: number;
  /** base64 of the exact listBytes and signature of the accepted list */
  listBytes: string;
  listSig: string;
  /** version -> base64 chain head, for every version accepted */
  chainHeads: Record<string, string>;
  /** device id -> base64 signPub, for every device seen in an accepted list */
  seenDevices: Record<string, string>;
};

export type ChainLinkJson = { deviceSeq: number; hash: string };

/** Why sync stopped in keys_untrusted, for the screen (M36a). */
export type Untrusted = { kind: "fork"; deviceId: string } | { kind: "record"; detail: string } | { kind: "keys"; detail: string };

const K = {
  state: "v2_state",
  account: "v2_account",
  trust: "v2_trust",
  bundle: "v2_bundle",
  seed: "v2_seed",
  cursor: "v2_cursor",
  chains: "v2_chains",
  own: "v2_own_chain",
  gapSince: "v2_gap_since",
  handoffWanted: "v2_handoff_wanted",
  awaitingHistory: "v2_awaiting_history",
  headPosted: "v2_head_posted",
  untrusted: "v2_untrusted",
  lastSyncAt: "v2_last_at",
  lastError: "v2_last_error",
  rotationAskedAt: "v2_rotation_asked_at",
  firstCatchUp: "v2_first_catch_up",
  digest: "v2_digest",
  stateKnown: "v2_state_known",
  checkpoints: "v2_checkpoints",
  rotationSeqs: "v2_rotation_seqs",
  oldVersionsEnd: "v2_old_versions_end",
  digestChecks: "v2_digest_checks",
  requeue: "v2_requeue",
  /** The Expo push token last sent to the server (#32), so it isn't
   * re-sent unchanged; cleared by clearV2 so a re-link re-registers. */
  pushTokenSent: "v2_push_token_sent",
  /** ms of a start over scheduled on the account (D6), as the last token or
   * pull reported it; drives the cancel banner on a linked device. Null
   * when none is pending. */
  scheduledStartOverAt: "v2_start_over_at",
} as const;

/** Meta keys of the stream-state digest (digest.ts). */
export const DIGEST_KEYS = { digest: K.digest, stateKnown: K.stateKnown, checkpoints: K.checkpoints, rotationSeqs: K.rotationSeqs, oldVersionsEnd: K.oldVersionsEnd, digestChecks: K.digestChecks } as const;

const json = <T>(db: DB, key: string): T | null => {
  const v = getMeta(db, key);
  return v === null ? null : (JSON.parse(v) as T);
};
const setJson = (db: DB, key: string, value: unknown) => setMeta(db, key, value === null ? null : JSON.stringify(value));

export const getV2State = (db: DB) => getMeta(db, K.state) as V2State | null;
export const setV2State = (db: DB, state: V2State | null) => setMeta(db, K.state, state);

export const getV2Account = (db: DB) => json<V2Account>(db, K.account);
export const setV2Account = (db: DB, a: V2Account | null) => setJson(db, K.account, a);

export const getTrust = (db: DB) => json<Trust>(db, K.trust);
export const setTrust = (db: DB, t: Trust | null) => setJson(db, K.trust, t);

/** The bundle, sealed under the bundle key (keys.ts sealBundleAtRest). */
export const getSealedBundle = (db: DB) => {
  const v = getMeta(db, K.bundle);
  return v ? fromBase64(v) : null;
};
export const setSealedBundle = (db: DB, b: Uint8Array | null) => setMeta(db, K.bundle, b ? toBase64(b) : null);

/** The seed part of this device's envelope, as it came (sealed to the
 * admin key), with the key version it belongs to. */
export type SealedSeed = { keyVersion: number; sealed: string };
export const getSealedSeed = (db: DB) => json<SealedSeed>(db, K.seed);
export const setSealedSeed = (db: DB, s: SealedSeed | null) => setJson(db, K.seed, s);

export const getCursor = (db: DB) => Number(getMeta(db, K.cursor) ?? 0);
export const setCursor = (db: DB, c: number) => setMeta(db, K.cursor, String(c));

export const getChains = (db: DB) => json<Record<string, ChainLinkJson>>(db, K.chains) ?? {};
export const setChains = (db: DB, c: Record<string, ChainLinkJson>) => setJson(db, K.chains, c);

/** This device's own chain: the last batch it queued. */
export const getOwnChain = (db: DB) => json<ChainLinkJson>(db, K.own);
export const setOwnChain = (db: DB, c: ChainLinkJson | null) => setJson(db, K.own, c);

export const getGapSince = (db: DB) => getMeta(db, K.gapSince);
export const setGapSince = (db: DB, at: string | null) => setMeta(db, K.gapSince, at);

/** This device is waiting for a handoff (after a link, an expired cursor or
 * a chain it can't repair). */
export const handoffWanted = (db: DB) => getMeta(db, K.handoffWanted) === "1";
export const setHandoffWanted = (db: DB, wanted: boolean) => setMeta(db, K.handoffWanted, wanted ? "1" : null);

/** This device joined with the recovery key while others stayed linked, and
 * the relay no longer had everything (#77): older history is still to come,
 * in a handoff from another device. Goes with the handoff, or once no other
 * device is left to send one. */
export const awaitingHistory = (db: DB) => getMeta(db, K.awaitingHistory) === "1";
export const setAwaitingHistory = (db: DB, on: boolean) => setMeta(db, K.awaitingHistory, on ? "1" : null);

export const getHeadPosted = (db: DB) => getMeta(db, K.headPosted);
export const setHeadPosted = (db: DB, v: string | null) => setMeta(db, K.headPosted, v);

export const getUntrusted = (db: DB) => json<Untrusted>(db, K.untrusted);
export const setUntrusted = (db: DB, u: Untrusted | null) => setJson(db, K.untrusted, u);

/** Set while a device that joined without a snapshot (a recovery, which
 * starts at the oldest kept batch) catches up for the first time: it has
 * no chain map, so it takes each sender's first batch as that sender's
 * start (docs/sync-v2-plan.md 4.10). Cleared once caught up. */
export const inFirstCatchUp = (db: DB) => getMeta(db, K.firstCatchUp) === "1";
export const setFirstCatchUp = (db: DB, on: boolean) => setMeta(db, K.firstCatchUp, on ? "1" : null);

/** Rows to push again as they are, whatever the push mark says: local rows
 * an imported handoff's stream state didn't have (4.12). */
export type RequeuedRow = { collection: string; id: string };
export const getRequeued = (db: DB) => json<RequeuedRow[]>(db, K.requeue) ?? [];
export const setRequeued = (db: DB, rows: RequeuedRow[]) => setJson(db, K.requeue, rows.length ? rows : null);

export const getRotationAskedAt = (db: DB) => getMeta(db, K.rotationAskedAt);
export const setRotationAskedAt = (db: DB, at: string | null) => setMeta(db, K.rotationAskedAt, at);
export const getPushTokenSent = (db: DB) => getMeta(db, K.pushTokenSent);
export const setPushTokenSent = (db: DB, token: string | null) => setMeta(db, K.pushTokenSent, token);

/** ms of a start over scheduled on the account (D6), or null. */
export const getScheduledStartOverAt = (db: DB): number | null => {
  const v = getMeta(db, K.scheduledStartOverAt);
  return v ? Number(v) : null;
};
export const setScheduledStartOverAt = (db: DB, at: number | null) => setMeta(db, K.scheduledStartOverAt, at === null ? null : String(at));

export function recordV2Result(db: DB, error: string | null, at = new Date().toISOString()) {
  if (error === null) setMeta(db, K.lastSyncAt, at);
  setMeta(db, K.lastError, error);
}

export type V2Status = {
  state: V2State | "off";
  account: V2Account | null;
  lastSyncAt: string | null;
  lastError: string | null;
  untrusted: Untrusted | null;
  outbox: number;
  /** older history is still to come from another device (#77) */
  awaitingHistory: boolean;
};

export function getV2Status(db: DB): V2Status {
  return {
    state: getV2State(db) ?? "off",
    account: getV2Account(db),
    lastSyncAt: getMeta(db, K.lastSyncAt),
    lastError: getMeta(db, K.lastError),
    untrusted: getUntrusted(db),
    outbox: db.select({ n: count() }).from(syncOutboxBatches).get()?.n ?? 0,
    awaitingHistory: awaitingHistory(db),
  };
}

/** Forgets the account on this device (logged out, removed, or before
 * linking again after a reset). Local data stays; queued batches go, since
 * no account will take them. `keepTrust` keeps the trust state (removed:
 * the device may be shown the list again). */
export function clearV2(db: DB, { keepTrust = false }: { keepTrust?: boolean } = {}) {
  db.transaction((tx) => {
    for (const [name, key] of Object.entries(K)) {
      if (keepTrust && name === "trust") continue;
      setMeta(tx, key, null);
    }
    tx.delete(syncOutboxBatches).run();
    tx.delete(syncRelayQuarantine).run();
    tx.delete(syncStreamState).run();
  });
}

// ---- the outbox queue ----

export type QueuedBatch = { deviceSeq: number; plaintext: Uint8Array };

export function queuedBatches(db: DB, limit = 1): QueuedBatch[] {
  return db
    .select()
    .from(syncOutboxBatches)
    .orderBy(asc(syncOutboxBatches.deviceSeq))
    .limit(limit)
    .all()
    .map((r) => ({ deviceSeq: r.deviceSeq, plaintext: fromBase64(r.plaintext) }));
}

export function dropQueued(db: DB, deviceSeq: number) {
  db.delete(syncOutboxBatches).where(eq(syncOutboxBatches.deviceSeq, deviceSeq)).run();
}

export function queueBatch(db: DB, deviceSeq: number, plaintext: Uint8Array) {
  db.insert(syncOutboxBatches).values({ deviceSeq, plaintext: toBase64(plaintext) }).run();
}
