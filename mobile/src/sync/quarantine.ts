import { asc, count, eq, gt, inArray } from "drizzle-orm";
import type { PulledRecord, SyncCollection } from "@pernce/core";
import { accounts, syncQuarantine } from "../db/schema";
import { allPages, type DB } from "../data/db";
import { COLLECTION_BY_NAME } from "./collections";
import { decryptRecord } from "./crypto";
import { applyIncoming, type IncomingRecord } from "./merge";

/** Pulled records this device couldn't apply. The pull cursor moves past
 * them, so that one bad record can't hold up the rest, and the server won't
 * send them again: they're kept here, still encrypted, and tried again
 * (engine.ts). What made one invalid may be fixed by a later record. */

/** Ciphertexts read per call: at their largest (16 KB each) they still fit
 * in what one synchronous call can return on web (about 1 MB). */
const CHUNK = 50;

type Failed = Pick<PulledRecord, "id" | "collection" | "hlc" | "keyVersion" | "ciphertext"> & { reason: string };

export function countQuarantined(db: DB): number {
  return db.select({ n: count() }).from(syncQuarantine).get()?.n ?? 0;
}

export function clearQuarantine(db: DB) {
  db.delete(syncQuarantine).run();
}

/** Brings the quarantine up to date with a pulled page. Runs in the
 * transaction that applies the page and moves the cursor, so a crash can't
 * lose a record between the two. Any record in the page replaces an older
 * rejected write of the same id, a tombstone included. */
export function updateQuarantine(tx: DB, page: PulledRecord[], failed: Failed[]) {
  if (countQuarantined(tx) > 0) {
    for (const r of page) {
      const held = tx.select({ hlc: syncQuarantine.hlc }).from(syncQuarantine).where(eq(syncQuarantine.id, r.id)).get();
      if (held && held.hlc <= r.hlc) tx.delete(syncQuarantine).where(eq(syncQuarantine.id, r.id)).run();
    }
  }
  for (const { id, collection, hlc, keyVersion, ciphertext, reason } of failed) {
    const held = tx.select({ hlc: syncQuarantine.hlc }).from(syncQuarantine).where(eq(syncQuarantine.id, id)).get();
    if (held && held.hlc > hlc) continue;
    const values = { collection, hlc, keyVersion, ciphertext, reason };
    tx.insert(syncQuarantine)
      .values({ id, ...values })
      .onConflictDoUpdate({ target: syncQuarantine.id, set: values })
      .run();
  }
}

function heldRecords(db: DB) {
  return allPages((afterId, limit) =>
    db
      .select({ id: syncQuarantine.id, collection: syncQuarantine.collection, hlc: syncQuarantine.hlc })
      .from(syncQuarantine)
      .where(afterId === null ? undefined : gt(syncQuarantine.id, afterId))
      .orderBy(asc(syncQuarantine.id))
      .limit(limit)
      .all(),
  );
}

/** Forgets rejected writes that a later write on this device has replaced. */
export function dropSuperseded(db: DB) {
  for (const held of heldRecords(db)) {
    const def = COLLECTION_BY_NAME.get(held.collection as SyncCollection);
    if (!def) continue;
    const t = def.table as unknown as typeof accounts;
    const local = db.select({ updatedAt: t.updatedAt }).from(t).where(eq(t.id, held.id)).get();
    if (local && local.updatedAt >= held.hlc) db.delete(syncQuarantine).where(eq(syncQuarantine.id, held.id)).run();
  }
}

/** Tries every quarantined record again, with the same checks and the same
 * last-writer-wins merge as a pulled one. Returns how many are settled. */
export function retryQuarantined(db: DB, dataKey: Uint8Array, keyVersion: number): number {
  const ids = heldRecords(db).map((r) => r.id);
  let settled = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const rows = db
      .select()
      .from(syncQuarantine)
      .where(inArray(syncQuarantine.id, ids.slice(i, i + CHUNK)))
      .all();
    const incoming: IncomingRecord[] = [];
    for (const r of rows) {
      if (r.keyVersion !== keyVersion || !r.ciphertext) continue;
      const collection = r.collection as SyncCollection;
      try {
        incoming.push({ id: r.id, collection, hlc: r.hlc, deleted: false, payload: decryptRecord(dataKey, collection, r.id, r.ciphertext) });
      } catch {
        // Still can't be opened; it stays.
      }
    }
    if (incoming.length === 0) continue;
    const rejected = applyIncoming(db, incoming, (tx, stillRejected) => {
      const failed = new Map(stillRejected.map((r) => [r.id, r.reason]));
      for (const r of incoming) {
        const reason = failed.get(r.id);
        if (reason === undefined) tx.delete(syncQuarantine).where(eq(syncQuarantine.id, r.id)).run();
        else tx.update(syncQuarantine).set({ reason }).where(eq(syncQuarantine.id, r.id)).run();
      }
    });
    settled += incoming.length - rejected.length;
  }
  return settled;
}
