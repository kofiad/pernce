// SPDX-License-Identifier: AGPL-3.0-only
import { and, eq, gt, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { deviceListFreshness, deviceListSigMessage, parseDeviceList, type DeviceList } from "@pernce/core/syncKeys";
import { ed25519PublicKeyProblem } from "@pernce/core/ed25519Checks";
import { toBase64 } from "@pernce/core/bytes";
import { type AccountState, type SignedListWire } from "@pernce/core/syncWire";
import { syncAccounts, syncDevices, syncHandoffs, syncPendingStartOver, type SyncAccount } from "../db/schema";
import type { EmailMessage } from "./email";
import type { SyncContext } from "./context";
import { badRequest, invalidList, invalidSignature, unauthorized } from "./errors";
import { bytes, verifyEd25519 } from "./signatures";

/** Pieces every sync v2 service shares: the account and its state, the
 * guarded account update that stands in for row locks on D1, signed-list
 * checks, and notice emails. */

export async function loadAccount(ctx: SyncContext, accountId: string): Promise<SyncAccount> {
  const [account] = await ctx.db.select().from(syncAccounts).where(eq(syncAccounts.id, accountId)).limit(1);
  if (!account) throw unauthorized();
  return account;
}

/** Devices waiting for a handoff that no live handoff answers yet. */
export async function openHandoffRequests(ctx: SyncContext, accountId: string): Promise<string[]> {
  const now = new Date(ctx.now());
  const answered = ctx.db
    .select({ id: syncHandoffs.targetDeviceId })
    .from(syncHandoffs)
    .where(and(eq(syncHandoffs.accountId, accountId), or(isNotNull(syncHandoffs.completedAt), gt(syncHandoffs.expiresAt, now))));
  const rows = await ctx.db
    .select({ id: syncDevices.id })
    .from(syncDevices)
    .where(and(eq(syncDevices.accountId, accountId), isNotNull(syncDevices.handoffRequestedAt), sql`${syncDevices.id} NOT IN ${answered}`));
  return rows.map((r) => r.id);
}

export async function accountState(ctx: SyncContext, account: SyncAccount): Promise<AccountState> {
  const [pending] = await ctx.db
    .select({ at: syncPendingStartOver.startOverAt })
    .from(syncPendingStartOver)
    .where(eq(syncPendingStartOver.accountId, account.id))
    .limit(1);
  return {
    keyVersion: account.keyVersion,
    listVersion: account.listVersion,
    needsRotation: account.needsRotation,
    keyCreatedAt: account.keyCreatedAt.getTime(),
    handoffRequests: await openHandoffRequests(ctx, account.id),
    startOverAt: pending ? pending.at.getTime() : null,
  };
}

// ---- guarded updates ----

/** The column a guard nulls out when the row changed after it was read. */
export type GuardColumn = "list_version" | "seq" | "key_version";

/** D1 has no row locks, so a batch that depends on what it read starts
 * with this: it sets `column` to `value` only if every `expect` condition
 * still holds, and to NULL otherwise, which the NOT NULL constraint turns
 * into an error that rolls the whole batch back (isGuardFailure). */
export function guardedAccountUpdate(
  ctx: SyncContext,
  accountId: string,
  column: GuardColumn,
  value: number,
  expect: SQL | undefined,
  set: { [K in keyof typeof syncAccounts.$inferInsert]?: (typeof syncAccounts.$inferInsert)[K] | SQL } = {},
) {
  const target = { list_version: "listVersion", seq: "seq", key_version: "keyVersion" } as const;
  return ctx.db
    .update(syncAccounts)
    .set({ ...set, [target[column]]: sql`CASE WHEN ${expect} THEN ${value} ELSE NULL END` })
    .where(eq(syncAccounts.id, accountId));
}

export function isGuardFailure(err: unknown, column: GuardColumn): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (e instanceof Error && e.message.includes(`NOT NULL constraint failed: sync_accounts.${column}`)) return true;
  }
  return false;
}

export function isUniqueFailure(err: unknown): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (e instanceof Error && /UNIQUE constraint failed|PRIMARY KEY/.test(e.message)) return true;
  }
  return false;
}

/** The account still has the versions the caller read. */
export const versionsUnchanged = (account: Pick<SyncAccount, "listVersion" | "keyVersion">) =>
  and(eq(syncAccounts.listVersion, account.listVersion), eq(syncAccounts.keyVersion, account.keyVersion));

// ---- signed lists ----

export type CheckedList = { list: DeviceList; listBytes: string; listSig: string };

/** Parses a signed list, checks the signature under `accountPub`, and that
 * it isn't from the future or expired. The exact bytes are kept: the
 * server never re-serializes a signed list (4.1). */
export async function checkSignedList(ctx: SyncContext, wire: SignedListWire, accountPub: Uint8Array): Promise<CheckedList> {
  const raw = bytes(wire.listBytes, "listBytes");
  let list: DeviceList;
  try {
    list = parseDeviceList(raw);
  } catch (err) {
    throw invalidList((err as Error).message);
  }
  if (!(await verifyEd25519(bytes(wire.listSig, "listSig", 64), deviceListSigMessage(raw), accountPub))) throw invalidSignature("device list");
  const fresh = deviceListFreshness(list, ctx.now());
  if (fresh !== "ok") throw invalidList(fresh === "expired" ? "it is older than 35 days" : "it is dated in the future");
  return { list, listBytes: toBase64(raw), listSig: wire.listSig };
}

export function accountKey(b64: string): Uint8Array {
  const key = bytes(b64, "accountPublicKey", 32);
  const problem = ed25519PublicKeyProblem(key);
  if (problem) throw badRequest(`accountPublicKey rejected (${problem}).`);
  return key;
}

export const currentAccountKey = (account: SyncAccount) => bytes(account.accountPublicKey, "accountPublicKey", 32);

/** The stored list: checked when it was accepted, so its keys aren't
 * checked again (CPU on the Workers free plan). */
export const currentList = (account: SyncAccount) => parseDeviceList(bytes(account.deviceList, "deviceList"), { checkKeys: false });

/** The statements that delete device rows (on removal), with the handoffs
 * they were waiting for left to expire. */
export function deleteDeviceRows(ctx: SyncContext, accountId: string, ids: string[]) {
  return ids.length ? [ctx.db.delete(syncDevices).where(and(eq(syncDevices.accountId, accountId), inArray(syncDevices.id, ids)))] : [];
}

export const deviceIsFree = async (ctx: SyncContext, id: string) =>
  (await ctx.db.select({ id: syncDevices.id }).from(syncDevices).where(eq(syncDevices.id, id)).limit(1)).length === 0;

// ---- notices ----

/** Sends a notice email; a failure is logged, never the request's. */
export async function notify(ctx: SyncContext, to: string, message: EmailMessage): Promise<void> {
  try {
    await ctx.mail(to, message);
  } catch (err) {
    console.error("Couldn't send a sync notice:", err);
  }
}

/** Silently wakes the account's other devices after `exceptDeviceId`
 * stores a batch (#32), so they sync without fast polling. Reads the other
 * devices' push tokens, pushes to them, and clears any Expo reports as
 * stale. Best-effort: it never throws, so a push problem can't fail the
 * batch, and it does nothing (no HTTP call) when no other device has a
 * token. */
export async function wakeDevices(ctx: SyncContext, accountId: string, exceptDeviceId: string): Promise<void> {
  try {
    const rows = await ctx.db
      .select({ token: syncDevices.pushToken })
      .from(syncDevices)
      .where(and(eq(syncDevices.accountId, accountId), isNotNull(syncDevices.pushToken), sql`${syncDevices.id} <> ${exceptDeviceId}`));
    const tokens = rows.map((r) => r.token).filter((t): t is string => t !== null);
    if (tokens.length === 0) return;
    const { invalidTokens } = await ctx.push(tokens);
    if (invalidTokens.length > 0) {
      await ctx.db.update(syncDevices).set({ pushToken: null }).where(and(eq(syncDevices.accountId, accountId), inArray(syncDevices.pushToken, invalidTokens)));
    }
  } catch (err) {
    console.error("Couldn't wake devices:", err);
  }
}
