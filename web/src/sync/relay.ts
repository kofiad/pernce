// SPDX-License-Identifier: AGPL-3.0-only
import { and, asc, count, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { fromBase64 } from "@pernce/core/bytes";
import { parseDeviceList } from "@pernce/core/syncKeys";
import { RELAY_LIMITS } from "@pernce/core/syncBatch";
import { type HandoffsResponse, type PullBatchesResponse } from "@pernce/core/syncWire";
import { emailCodes, syncAccounts, syncBatches, syncDevices, syncHandoffChunks, syncHandoffs, syncResetDevices } from "../db/schema";
import { runBatch } from "../db/batch";
import type { SyncContext } from "./context";
import { accountState, guardedAccountUpdate, isGuardFailure, loadAccount, notify, wakeDevices } from "./common";
import { idleDeviceMessage } from "./email";
import { SyncHttpError, badRequest, keyChanged, notFound, quotaExceeded } from "./errors";
import { pruneLinks } from "./links";
import { headOf } from "./devices";
import { CODE_ATTEMPT_WINDOW_MS, finalizeDueStartOvers } from "./accounts";
import type { AccessClaims } from "./tokens";

/** The relay (docs/sync-v2-plan.md 4.10, 4.11): sealed batches numbered by
 * the account's seq and kept 30 days, and handoffs stored as chunks. The
 * server can't read either; it only orders, stores and deletes. */

/** Bounds one pull response, well under Vercel's 4.5 MB limit. */
const PULL_MAX_BYTES = 2 * 1024 * 1024;
const PUSH_ATTEMPTS = 6;
const RESET_DEVICES_TTL_MS = 90 * 24 * 3_600_000;
const IDLE_MS = 90 * 24 * 3_600_000;

const byteLength = (b64: string) => (b64.length / 4) * 3 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

// ---------------------------------------------------------------------------
// Batches

/** Stores a batch under the next seq. The batch starts with a guard on the
 * account's seq and key version, so batches commit in seq order (a pull
 * cursor can't skip one that commits late) and nothing is stored under a
 * key version a rotation has just retired. */
export async function postBatch(claims: AccessClaims, input: { keyVersion: number; ciphertext: string }, ctx: SyncContext): Promise<{ seq: number }> {
  const size = byteLength(input.ciphertext);
  if (size > RELAY_LIMITS.batchBytes || size < 40) throw badRequest("A batch is 40 bytes to 64 KiB of ciphertext.");
  for (let attempt = 1; ; attempt++) {
    const account = await loadAccount(ctx, claims.accountId);
    if (input.keyVersion !== account.keyVersion) throw keyChanged();
    if (account.storageBytes + size > ctx.config.quotaBytes) throw quotaExceeded();
    const seq = account.seq + 1;
    try {
      await runBatch(ctx.db, [
        guardedAccountUpdate(ctx, account.id, "seq", seq, and(eq(syncAccounts.seq, account.seq), eq(syncAccounts.keyVersion, account.keyVersion)), {
          storageBytes: sql`${syncAccounts.storageBytes} + ${size}`,
        }),
        ctx.db.insert(syncBatches).values({
          accountId: account.id,
          seq,
          keyVersion: input.keyVersion,
          deviceId: claims.deviceId,
          ciphertext: input.ciphertext,
          size,
          createdAt: new Date(ctx.now()),
        }),
      ]);
      await wakeDevices(ctx, account.id, claims.deviceId);
      return { seq };
    } catch (err) {
      if (!isGuardFailure(err, "seq")) throw err;
      if (attempt >= PUSH_ATTEMPTS) throw new SyncHttpError(503, "internal", "Another device is syncing right now. Try again in a moment.");
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 25 * attempt));
    }
  }
}

/** Batches after `since`, oldest first, with the account's state. Writes
 * nothing: devices keep their own cursors. */
export async function pullBatches(claims: AccessClaims, since: number, limit: number, ctx: SyncContext): Promise<PullBatchesResponse> {
  const account = await loadAccount(ctx, claims.accountId);
  if (since < account.prunedSeq) {
    throw new SyncHttpError(410, "cursor_expired", "Changes this old are no longer kept. Catch up from another device or a backup.", {
      prunedSeq: account.prunedSeq,
    });
  }
  const rows = await ctx.db
    .select()
    .from(syncBatches)
    .where(and(eq(syncBatches.accountId, account.id), gt(syncBatches.seq, since)))
    .orderBy(asc(syncBatches.seq))
    .limit(limit + 1);
  const batches: PullBatchesResponse["batches"] = [];
  let bytes = 0;
  for (const r of rows.slice(0, limit)) {
    // Always at least one batch, so a cursor can't get stuck.
    if (batches.length > 0 && bytes + r.size > PULL_MAX_BYTES) break;
    bytes += r.size;
    batches.push({ seq: r.seq, keyVersion: r.keyVersion, deviceId: r.deviceId, ciphertext: r.ciphertext });
  }
  const hasMore = rows.length > batches.length;
  // Head reports only on the last page: a device compares state digests
  // once it has caught up (4.12).
  const heads = hasMore ? [] : (await ctx.db.select().from(syncDevices).where(eq(syncDevices.accountId, account.id))).map(headOf).filter((h) => h !== null);
  return {
    ...(await accountState(ctx, account)),
    batches,
    cursor: batches.at(-1)?.seq ?? Math.max(since, 0),
    hasMore,
    seq: account.seq,
    heads,
  };
}

// ---------------------------------------------------------------------------
// Handoffs (4.11)

export async function requestHandoff(claims: AccessClaims, ctx: SyncContext): Promise<void> {
  await ctx.db.update(syncDevices).set({ handoffRequestedAt: new Date(ctx.now()) }).where(eq(syncDevices.id, claims.deviceId));
}

/** A source claims a target's request. Only one live handoff per target:
 * a second source gets handoff_taken until the first finishes or its claim
 * runs out (10 minutes). */
export async function createHandoff(
  claims: AccessClaims,
  input: { handoffId: string; targetDeviceId: string; keyVersion: number; sealedDesc: string; size: number; chunks: number },
  ctx: SyncContext,
): Promise<void> {
  if (input.targetDeviceId === claims.deviceId) throw badRequest("A device can't hand off to itself.");
  if (input.chunks !== Math.ceil(input.size / RELAY_LIMITS.handoffChunkBytes)) throw badRequest("chunks doesn't match size.");
  const account = await loadAccount(ctx, claims.accountId);
  if (input.keyVersion !== account.keyVersion) throw keyChanged();
  const [target] = await ctx.db
    .select()
    .from(syncDevices)
    .where(and(eq(syncDevices.id, input.targetDeviceId), eq(syncDevices.accountId, account.id)))
    .limit(1);
  if (!target?.handoffRequestedAt) throw notFound("handoff request");
  if (account.storageBytes + input.size > ctx.config.quotaBytes) throw quotaExceeded();
  const now = new Date(ctx.now());
  const [live] = await ctx.db
    .select({ n: count() })
    .from(syncHandoffs)
    .where(and(eq(syncHandoffs.targetDeviceId, input.targetDeviceId), or(isNotNull(syncHandoffs.completedAt), gt(syncHandoffs.expiresAt, now))));
  if (live.n > 0) throw new SyncHttpError(409, "handoff_taken", "Another device is already handing off to this one.");
  await ctx.db.insert(syncHandoffs).values({
    id: input.handoffId,
    accountId: account.id,
    targetDeviceId: input.targetDeviceId,
    sourceDeviceId: claims.deviceId,
    keyVersion: input.keyVersion,
    sealedDesc: input.sealedDesc,
    size: input.size,
    chunks: input.chunks,
    expiresAt: new Date(now.getTime() + RELAY_LIMITS.handoffClaimMs),
  });
}

async function ownHandoff(ctx: SyncContext, claims: AccessClaims, id: string, role: "source" | "target") {
  const [h] = await ctx.db
    .select()
    .from(syncHandoffs)
    .where(and(eq(syncHandoffs.id, id), eq(syncHandoffs.accountId, claims.accountId)))
    .limit(1);
  if (!h || h.expiresAt.getTime() < ctx.now()) throw notFound("handoff");
  if ((role === "source" ? h.sourceDeviceId : h.targetDeviceId) !== claims.deviceId) throw notFound("handoff");
  return h;
}

export async function putHandoffChunk(claims: AccessClaims, id: string, n: number, data: string, ctx: SyncContext): Promise<void> {
  const h = await ownHandoff(ctx, claims, id, "source");
  if (h.completedAt) throw badRequest("This handoff is already complete.");
  if (n >= h.chunks) throw badRequest("No such chunk.");
  const size = byteLength(data);
  const expected = n < h.chunks - 1 ? RELAY_LIMITS.handoffChunkBytes : h.size - RELAY_LIMITS.handoffChunkBytes * (h.chunks - 1);
  if (size !== expected) throw badRequest(`Chunk ${n} must be ${expected} bytes.`);
  const [old] = await ctx.db
    .select({ size: syncHandoffChunks.size })
    .from(syncHandoffChunks)
    .where(and(eq(syncHandoffChunks.handoffId, id), eq(syncHandoffChunks.n, n)));
  await runBatch(ctx.db, [
    ctx.db
      .insert(syncHandoffChunks)
      .values({ handoffId: id, n, data, size })
      .onConflictDoUpdate({ target: [syncHandoffChunks.handoffId, syncHandoffChunks.n], set: { data, size } }),
    ctx.db
      .update(syncAccounts)
      .set({ storageBytes: sql`${syncAccounts.storageBytes} + ${size - (old?.size ?? 0)}` })
      .where(eq(syncAccounts.id, claims.accountId)),
  ]);
}

/** Every chunk is there: the handoff becomes visible to its target for 7
 * days, and the target's request is answered. */
export async function completeHandoff(claims: AccessClaims, id: string, ctx: SyncContext): Promise<void> {
  const h = await ownHandoff(ctx, claims, id, "source");
  const [have] = await ctx.db
    .select({ n: count(), bytes: sql<number>`coalesce(sum(${syncHandoffChunks.size}), 0)` })
    .from(syncHandoffChunks)
    .where(eq(syncHandoffChunks.handoffId, id));
  if (have.n !== h.chunks || Number(have.bytes) !== h.size) throw badRequest("Some chunks are missing.");
  const now = ctx.now();
  await runBatch(ctx.db, [
    ctx.db
      .update(syncHandoffs)
      .set({ completedAt: new Date(now), expiresAt: new Date(now + RELAY_LIMITS.handoffTtlMs) })
      .where(eq(syncHandoffs.id, id)),
    ctx.db.update(syncDevices).set({ handoffRequestedAt: null }).where(eq(syncDevices.id, h.targetDeviceId)),
  ]);
}

export async function listHandoffs(claims: AccessClaims, ctx: SyncContext): Promise<HandoffsResponse> {
  const rows = await ctx.db
    .select()
    .from(syncHandoffs)
    .where(and(eq(syncHandoffs.targetDeviceId, claims.deviceId), eq(syncHandoffs.accountId, claims.accountId), isNotNull(syncHandoffs.completedAt), gt(syncHandoffs.expiresAt, new Date(ctx.now()))));
  return {
    handoffs: rows.map((h) => ({ handoffId: h.id, sourceDeviceId: h.sourceDeviceId, keyVersion: h.keyVersion, sealedDesc: h.sealedDesc, size: h.size, chunks: h.chunks })),
  };
}

export async function getHandoffChunk(claims: AccessClaims, id: string, n: number, ctx: SyncContext): Promise<{ data: string }> {
  const h = await ownHandoff(ctx, claims, id, "target");
  if (!h.completedAt) throw notFound("handoff");
  const [chunk] = await ctx.db
    .select({ data: syncHandoffChunks.data })
    .from(syncHandoffChunks)
    .where(and(eq(syncHandoffChunks.handoffId, id), eq(syncHandoffChunks.n, n)));
  if (!chunk) throw notFound("chunk");
  return chunk;
}

/** The target has imported it (or gives up on it): delete it and its chunks. */
export async function deleteHandoff(claims: AccessClaims, id: string, ctx: SyncContext): Promise<void> {
  await ownHandoff(ctx, claims, id, "target");
  await runBatch(ctx.db, [...deleteHandoffs(ctx, eq(syncHandoffs.id, id))]);
}

/** Deletes the handoffs matching `where`, their chunks, and their bytes
 * from each account's storage. */
function deleteHandoffs(ctx: SyncContext, where: ReturnType<typeof eq> | undefined) {
  const ids = ctx.db.select({ id: syncHandoffs.id }).from(syncHandoffs).where(where);
  const chunkBytes = (accountColumn: typeof syncAccounts.id) =>
    sql`coalesce((select sum(c.size) from ${syncHandoffChunks} c join ${syncHandoffs} h on h.id = c.handoff_id where h.account_id = ${accountColumn} and h.id in ${ids}), 0)`;
  return [
    ctx.db
      .update(syncAccounts)
      .set({ storageBytes: sql`max(0, ${syncAccounts.storageBytes} - ${chunkBytes(syncAccounts.id)})` })
      .where(sql`${syncAccounts.id} in (select ${syncHandoffs.accountId} from ${syncHandoffs} where ${where})`),
    ctx.db.delete(syncHandoffChunks).where(sql`${syncHandoffChunks.handoffId} in ${ids}`),
    ctx.db.delete(syncHandoffs).where(where),
  ] as const;
}

// ---------------------------------------------------------------------------
// Daily cleanup

/** Batches older than 30 days (raising each account's pruned_seq), expired
 * handoffs, links and email codes, old start-over records, and one email
 * per device idle for 90 days. */
export async function pruneSyncData(ctx: SyncContext) {
  const now = ctx.now();
  const cutoff = new Date(now - RELAY_LIMITS.batchTtlMs);
  const old = and(eq(syncBatches.accountId, syncAccounts.id), lt(syncBatches.createdAt, cutoff));
  const [{ n: batchCount }] = await ctx.db.select({ n: count() }).from(syncBatches).where(lt(syncBatches.createdAt, cutoff));
  const [{ n: handoffCount }] = await ctx.db.select({ n: count() }).from(syncHandoffs).where(lt(syncHandoffs.expiresAt, new Date(now)));
  await runBatch(ctx.db, [
    ctx.db
      .update(syncAccounts)
      .set({
      prunedSeq: sql`max(${syncAccounts.prunedSeq}, coalesce((select max(${syncBatches.seq}) from ${syncBatches} where ${old}), 0))`,
      storageBytes: sql`max(0, ${syncAccounts.storageBytes} - coalesce((select sum(${syncBatches.size}) from ${syncBatches} where ${old}), 0))`,
    })
      .where(sql`exists (select 1 from ${syncBatches} where ${old})`),
    ctx.db.delete(syncBatches).where(lt(syncBatches.createdAt, cutoff)),
    ...deleteHandoffs(ctx, lt(syncHandoffs.expiresAt, new Date(now))),
  ]);
  const links = await pruneLinks(ctx);
  // Kept until the guess window ends too, so its count can't be reset by waiting a day for the prune.
  const codes = await ctx.db
    .delete(emailCodes)
    .where(and(lt(emailCodes.expiresAt, new Date(now)), lt(emailCodes.attemptsSince, new Date(now - CODE_ATTEMPT_WINDOW_MS))))
    .returning({ email: emailCodes.email });
  await ctx.db.delete(syncResetDevices).where(lt(syncResetDevices.resetAt, new Date(now - RESET_DEVICES_TTL_MS)));
  const idle = await notifyIdleDevices(ctx, now);
  // The backstop for a scheduled start over whose device never returned (D6).
  const startOvers = await finalizeDueStartOvers(ctx);
  return { batches: batchCount, handoffs: handoffCount, links: links.length, emailCodes: codes.length, idleNotices: idle, startOvers };
}

/** One email per device that hasn't synced for 90 days (D4: never removed
 * automatically). */
async function notifyIdleDevices(ctx: SyncContext, now: number): Promise<number> {
  const idle = await ctx.db
    .select({ id: syncDevices.id, accountId: syncDevices.accountId, email: syncAccounts.email, list: syncAccounts.deviceList })
    .from(syncDevices)
    .innerJoin(syncAccounts, eq(syncAccounts.id, syncDevices.accountId))
    .where(and(isNull(syncDevices.idleNotifiedAt), lt(syncDevices.lastSeenAt, new Date(now - IDLE_MS))));
  for (const d of idle) {
    const name = parseDeviceList(fromBase64(d.list)).devices.find((e) => e.id === d.id)?.name ?? "A device";
    await notify(ctx, d.email, idleDeviceMessage(name));
    await ctx.db.update(syncDevices).set({ idleNotifiedAt: new Date(now) }).where(eq(syncDevices.id, d.id));
  }
  return idle.length;
}
