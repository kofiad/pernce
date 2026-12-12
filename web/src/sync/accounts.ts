// SPDX-License-Identifier: AGPL-3.0-only
import { timingSafeEqual } from "node:crypto";
import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import { authMessage, deleteAccountMessage, diffDeviceLists, parseDeviceList, startOverFinalizeMessage, SYNC_V2_LIMITS, type DeviceEntry } from "@pernce/core/syncKeys";
import { type RecoverConfirmResponse, type TokenResponse, type VerifyResponse, type JoinedResponse, type StartOverFinishResponse } from "@pernce/core/syncWire";
import {
  emailCodes,
  syncAccounts,
  syncBatches,
  syncDevices,
  syncHandoffChunks,
  syncHandoffs,
  syncKeyTransitions,
  syncLinks,
  syncPendingStartOver,
  syncResetDevices,
  type EMAIL_CODE_PURPOSES,
  type SyncAccount,
  type SyncPendingStartOver,
} from "../db/schema";
import { runBatch } from "../db/batch";
import { createRateLimiter } from "../lib/rate-limit";
import type { SyncContext } from "./context";
import {
  accountKey,
  accountState,
  checkSignedList,
  currentAccountKey,
  currentList,
  deleteDeviceRows,
  deviceIsFree,
  guardedAccountUpdate,
  isGuardFailure,
  isUniqueFailure,
  loadAccount,
  notify,
  versionsUnchanged,
  wakeDevices,
} from "./common";
import {
  alreadyRegisteredMessage,
  recoverCodeMessage,
  recoveredMessage,
  startedOverMessage,
  startOverCancelledMessage,
  startOverStaleMessage,
  startOverCodeMessage,
  startOverScheduledMessage,
  verifyEmailMessage,
} from "./email";
import {
  SyncHttpError,
  accountReset,
  badRequest,
  devicesChanged,
  deviceRemoved,
  invalidCode,
  invalidList,
  invalidSignature,
  keyChanged,
  notFound,
  rateLimited,
  startOverCancelled,
} from "./errors";
import { bytes, verifyEd25519 } from "./signatures";
import { createAccessToken, hashEmailCode, hashOpaqueToken, newEmailCode, newOpaqueToken, type AccessClaims } from "./tokens";

/** Accounts, device authentication, recovery and start over for sync v2
 * (docs/sync-v2-plan.md 4.2, 4.3, 4.6, 4.7). There are no passwords: a
 * device proves who it is by signing, and only the email code gates
 * creating an account, recovering (with the recovery key on the device)
 * and starting over. */

const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_RESEND_MS = 60 * 1000;
/** Guesses per email and purpose in one window, however many codes are
 * sent in it: a fresh code doesn't reset the count, or anyone could guess
 * a 6-digit code online by asking for a new one every minute. */
const CODE_MAX_ATTEMPTS = 10;
export const CODE_ATTEMPT_WINDOW_MS = 24 * 60 * 60 * 1000;

// In-memory, per instance (see lib/rate-limit.ts).
const signupLimiter = createRateLimiter("sync-signup", { windowMs: 60 * 60 * 1000, max: 5 });
/** Emails sent to one address, so the server can't be used to flood an inbox. */
const emailLimiter = createRateLimiter("sync-email", { windowMs: 60 * 60 * 1000, max: 6 });
const tokenLimiter = createRateLimiter("sync-token", { windowMs: 10 * 60 * 1000, max: 30 });
const recoverLimiter = createRateLimiter("sync-recover", { windowMs: 60 * 60 * 1000, max: 10 });

type Purpose = (typeof EMAIL_CODE_PURPOSES)[number];

async function findByEmail(ctx: SyncContext, email: string): Promise<SyncAccount | undefined> {
  const [account] = await ctx.db.select().from(syncAccounts).where(eq(syncAccounts.email, email)).limit(1);
  return account;
}

async function sendCode(email: string, purpose: Purpose, ctx: SyncContext) {
  const now = ctx.now();
  const where = and(eq(emailCodes.email, email), eq(emailCodes.purpose, purpose));
  const [last] = await ctx.db.select({ createdAt: emailCodes.createdAt, attemptsSince: emailCodes.attemptsSince }).from(emailCodes).where(where);
  if (last && now - last.createdAt.getTime() < CODE_RESEND_MS) return;
  if (emailLimiter.isLimited(email)) return;
  emailLimiter.hit(email);

  const code = newEmailCode();
  const newWindow = !last || now - last.attemptsSince.getTime() >= CODE_ATTEMPT_WINDOW_MS;
  const values = {
    codeHash: hashEmailCode(ctx.config.sessionSecret, email, purpose, code),
    expiresAt: new Date(now + CODE_TTL_MS),
    createdAt: new Date(now),
    // The guess count carries over to the new code until its window ends.
    ...(newWindow ? { attempts: 0, attemptsSince: new Date(now) } : {}),
  };
  await ctx.db
    .insert(emailCodes)
    .values({ email, purpose, attempts: 0, attemptsSince: new Date(now), ...values })
    .onConflictDoUpdate({ target: [emailCodes.email, emailCodes.purpose], set: values });
  const message = purpose === "verify" ? verifyEmailMessage(code) : purpose === "recover" ? recoverCodeMessage(code) : startOverCodeMessage(code);
  try {
    await ctx.mail(email, message);
  } catch (err) {
    // Nobody got this code: kill it and don't let it hold off the retry,
    // but keep the row, and with it the guess count.
    await ctx.db.update(emailCodes).set({ expiresAt: new Date(0), createdAt: new Date(0) }).where(where);
    throw err;
  }
}

/** Checks an emailed code and uses it up. Every guess counts against the
 * window's budget (CODE_MAX_ATTEMPTS), and the count goes up before the
 * comparison, so parallel guesses can't share one attempt. */
async function consumeCode(email: string, purpose: Purpose, code: string, ctx: SyncContext, { keep = false }: { keep?: boolean } = {}): Promise<void> {
  const where = and(eq(emailCodes.email, email), eq(emailCodes.purpose, purpose));
  const [token] = await ctx.db
    .update(emailCodes)
    .set({ attempts: sql`${emailCodes.attempts} + 1` })
    .where(where)
    .returning();
  if (!token || token.expiresAt.getTime() < ctx.now() || token.attempts > CODE_MAX_ATTEMPTS) throw invalidCode();
  const expected = Buffer.from(token.codeHash, "hex");
  const given = Buffer.from(hashEmailCode(ctx.config.sessionSecret, email, purpose, code), "hex");
  if (!timingSafeEqual(expected, given)) throw invalidCode();
  // Checked, but left for the real request (start over's key version answer).
  if (keep) return;
  // Conditional on the hash, so two requests with the right code can't both use it.
  const [used] = await ctx.db
    .delete(emailCodes)
    .where(and(where, eq(emailCodes.codeHash, token.codeHash)))
    .returning();
  if (!used) throw invalidCode();
}

async function signupsClosed(ctx: SyncContext): Promise<boolean> {
  const [{ n }] = await ctx.db.select({ n: count() }).from(syncAccounts);
  return n >= ctx.config.maxUsers;
}

const closed = () => new SyncHttpError(403, "signups_closed", "This server isn't taking new sign-ups right now.");

// ---------------------------------------------------------------------------
// Creating an account (4.2)

/** Always 202 to the caller: a new email gets a code, an email with an
 * account gets the "you already have an account" email instead. */
export async function signup(email: string, ip: string, ctx: SyncContext): Promise<void> {
  if (signupLimiter.isLimited(ip)) throw rateLimited();
  signupLimiter.hit(ip);
  if (await findByEmail(ctx, email)) {
    if (!emailLimiter.isLimited(email)) {
      emailLimiter.hit(email);
      await ctx.mail(email, alreadyRegisteredMessage());
    }
    return;
  }
  if (await signupsClosed(ctx)) throw closed();
  await sendCode(email, "verify", ctx);
}

export type VerifyInput = {
  email: string;
  code: string;
  accountPublicKey: string;
  listBytes: string;
  listSig: string;
  wrappedRecovery: string;
  envelope: { data: string; seed: string };
};

/** Creates the account and its first device in one batch. Never replaces
 * an existing account: an email that has one answers invalid_code, as a
 * wrong code would. */
export async function verify(input: VerifyInput, ctx: SyncContext): Promise<VerifyResponse> {
  if (await findByEmail(ctx, input.email)) throw invalidCode();
  const pub = accountKey(input.accountPublicKey);
  const { list, listBytes, listSig } = await checkSignedList(ctx, input, pub);
  if (list.listVersion !== 1 || list.keyVersion !== 1 || list.devices.length !== 1) throw invalidList("a new account's list is version 1 with one device");
  const device = list.devices[0];
  if (!(await deviceIsFree(ctx, device.id))) throw badRequest("That device id is already in use. Make a new one.");
  await consumeCode(input.email, "verify", input.code, ctx);
  if (await signupsClosed(ctx)) throw closed();

  const now = new Date(ctx.now());
  const accountId = crypto.randomUUID();
  try {
    await runBatch(ctx.db, [
      ctx.db.insert(syncAccounts).values({
        id: accountId,
        email: input.email,
        accountPublicKey: input.accountPublicKey,
        keyVersion: 1,
        keyCreatedAt: now,
        deviceList: listBytes,
        deviceListSig: listSig,
        listVersion: 1,
        wrappedRecovery: input.wrappedRecovery,
        createdAt: now,
      }),
      insertDevice(ctx, accountId, device, input.envelope, now),
    ]);
  } catch (err) {
    // The email or device id was taken between the checks and the batch.
    if (isUniqueFailure(err)) throw invalidCode();
    throw err;
  }
  return { accountId, cursor: 0 };
}

export function insertDevice(ctx: SyncContext, accountId: string, d: DeviceEntry, envelope: { data: string; seed: string }, now: Date, extra: { handoffRequestedAt?: Date } = {}) {
  return ctx.db.insert(syncDevices).values({
    id: d.id,
    accountId,
    signPublicKey: Buffer.from(d.signPub).toString("base64"),
    envelopeData: envelope.data,
    envelopeSeed: envelope.seed,
    createdAt: now,
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Authenticating a device (4.3)

/** The audience devices sign for: SYNC_PUBLIC_ORIGIN, or the request's
 * own origin when it isn't set. */
export const audienceFor = (ctx: SyncContext, requestUrl: string) => ctx.config.publicOrigin ?? new URL(requestUrl).origin;

/** 403 for a device that isn't in any account: account_reset if a start
 * over removed it, device_removed otherwise. */
export async function missingDevice(ctx: SyncContext, deviceId: string): Promise<never> {
  const [reset] = await ctx.db.select().from(syncResetDevices).where(eq(syncResetDevices.deviceId, deviceId)).limit(1);
  throw reset ? accountReset() : deviceRemoved();
}

/** Checks a device-signed timestamp (token, account deletion): known
 * device, valid signature, within ±2 minutes, and above the last one used. */
async function checkDeviceSignature(ctx: SyncContext, deviceId: string, ts: number, sig: string, message: Uint8Array) {
  const [device] = await ctx.db.select().from(syncDevices).where(eq(syncDevices.id, deviceId)).limit(1);
  if (!device) return missingDevice(ctx, deviceId);
  if (!(await verifyEd25519(bytes(sig, "sig", 64), message, bytes(device.signPublicKey, "signPublicKey", 32)))) throw invalidSignature("device");
  const now = ctx.now();
  if (Math.abs(ts - now) > SYNC_V2_LIMITS.authSkewMs) {
    throw new SyncHttpError(400, "clock_skew", "This device's clock is off. Retry with the server's time.", { serverTime: now });
  }
  const [updated] = await ctx.db
    .update(syncDevices)
    .set({ lastAuthTs: ts, lastSeenAt: new Date(now) })
    .where(and(eq(syncDevices.id, deviceId), lt(syncDevices.lastAuthTs, ts)))
    .returning({ accountId: syncDevices.accountId });
  if (!updated) throw new SyncHttpError(409, "auth_replay", "That timestamp was already used. Retry with a later one.");
  return updated.accountId;
}

export async function token(input: { deviceId: string; ts: number; sig: string }, audience: string, ctx: SyncContext): Promise<TokenResponse> {
  if (tokenLimiter.isLimited(input.deviceId)) throw rateLimited();
  tokenLimiter.hit(input.deviceId);
  const accountId = await checkDeviceSignature(ctx, input.deviceId, input.ts, input.sig, authMessage(audience, input.deviceId, input.ts));
  const account = await loadAccount(ctx, accountId);
  const access = await createAccessToken(ctx.config.sessionSecret, { accountId, deviceId: input.deviceId }, ctx.now());
  return { accessToken: access.token, accessTokenExpiresAt: access.expiresAt, accountId, ...(await accountState(ctx, account)) };
}

// ---------------------------------------------------------------------------
// Recovery (4.6)

export async function recover(email: string, ip: string, ctx: SyncContext): Promise<void> {
  if (recoverLimiter.isLimited(ip)) throw rateLimited();
  recoverLimiter.hit(ip);
  if (await findByEmail(ctx, email)) await sendCode(email, "recover", ctx);
}

export async function recoverConfirm(email: string, code: string, ctx: SyncContext): Promise<RecoverConfirmResponse> {
  await consumeCode(email, "recover", code, ctx);
  const account = await findByEmail(ctx, email);
  if (!account) throw invalidCode();
  const recoverToken = newOpaqueToken();
  await ctx.db
    .update(syncAccounts)
    .set({ recoverTokenHash: hashOpaqueToken(recoverToken), recoverExpiresAt: new Date(ctx.now() + SYNC_V2_LIMITS.recoverTokenMs) })
    .where(eq(syncAccounts.id, account.id));
  return {
    recoverToken,
    accountPublicKey: account.accountPublicKey,
    keyVersion: account.keyVersion,
    listBytes: account.deviceList,
    listSig: account.deviceListSig,
    wrappedRecovery: account.wrappedRecovery,
  };
}

/** Adds the recovering device, optionally logging every other device out
 * in the same list (which sets needs_rotation). One use per token. */
export async function recoverFinish(
  input: { recoverToken: string; listBytes: string; listSig: string; envelope: { data: string; seed: string } },
  ctx: SyncContext,
): Promise<JoinedResponse> {
  const [account] = await ctx.db
    .select()
    .from(syncAccounts)
    .where(and(eq(syncAccounts.recoverTokenHash, hashOpaqueToken(input.recoverToken)), gt(syncAccounts.recoverExpiresAt, new Date(ctx.now()))))
    .limit(1);
  if (!account) throw new SyncHttpError(401, "unauthorized", "That recovery has expired. Start again.");
  const { list, listBytes, listSig } = await checkSignedList(ctx, input, currentAccountKey(account));
  const before = currentList(account);
  if (list.listVersion !== account.listVersion + 1) throw devicesChanged();
  if (list.keyVersion !== account.keyVersion) throw invalidList("it must keep the key version");
  const change = diffDeviceLists(before, list);
  if (change.added.length !== 1 || change.changed.length > 0) throw invalidList("recovery adds exactly one device");
  if (change.removed.length !== 0 && change.removed.length !== before.devices.length) throw invalidList("recovery removes every other device or none");
  const device = change.added[0];
  if (!(await deviceIsFree(ctx, device.id))) throw badRequest("That device id is already in use. Make a new one.");

  const now = new Date(ctx.now());
  const removing = change.removed.length > 0;
  try {
    await runBatch(ctx.db, [
      guardedAccountUpdate(ctx, account.id, "list_version", list.listVersion, versionsUnchanged(account), {
        deviceList: listBytes,
        deviceListSig: listSig,
        recoverTokenHash: null,
        recoverExpiresAt: null,
        ...(removing ? { needsRotation: true } : {}),
      }),
      ...deleteDeviceRows(ctx, account.id, change.removed.map((d) => d.id)),
      insertDevice(ctx, account.id, device, input.envelope, now),
    ]);
  } catch (err) {
    if (isGuardFailure(err, "list_version")) throw devicesChanged();
    throw err;
  }
  await notify(ctx, account.email, recoveredMessage(device.name));
  return { accountId: account.id, cursor: account.prunedSeq };
}

// ---------------------------------------------------------------------------
// Start over (4.7)

export async function startOver(email: string, ip: string, ctx: SyncContext): Promise<void> {
  if (recoverLimiter.isLimited(ip)) throw rateLimited();
  recoverLimiter.hit(ip);
  if (await findByEmail(ctx, email)) await sendCode(email, "start_over", ctx);
}

export type StartOverInput = VerifyInput;

/** The whole new-account material a start over installs, parsed once from
 * the request and, under a delay, read back from the pending row. */
type StartOverMaterial = {
  accountPublicKey: string;
  keyVersion: number;
  listBytes: string;
  listSig: string;
  wrappedRecovery: string;
  envelope: { data: string; seed: string };
};

const pendingMaterial = (p: SyncPendingStartOver): StartOverMaterial => ({
  accountPublicKey: p.accountPublicKey,
  keyVersion: p.keyVersion,
  listBytes: p.deviceList,
  listSig: p.deviceListSig,
  wrappedRecovery: p.wrappedRecovery,
  envelope: { data: p.envelopeData, seed: p.envelopeSeed },
});

/** Validates a start over, then either runs it at once (the default, and
 * right for the single-user personal instance) or, where
 * SYNC_START_OVER_DELAY_MS is set, schedules it and lets any linked device
 * cancel it until then (D6, 4.7). The requesting device finishes a
 * scheduled one with /start-over/finalize once the delay elapses; the
 * daily cron is the backstop if it never returns. */
export async function startOverFinish(input: StartOverInput, ctx: SyncContext): Promise<StartOverFinishResponse> {
  const account = await findByEmail(ctx, input.email);
  if (!account) throw invalidCode();
  const pub = accountKey(input.accountPublicKey);
  const { list, listBytes, listSig } = await checkSignedList(ctx, input, pub);
  const keyVersion = account.keyVersion + 1;
  if (list.listVersion !== 1 || list.devices.length !== 1) throw invalidList("a start over's list is version 1 with one device");
  if (list.keyVersion !== keyVersion) {
    // A device that lost everything can't know the key version. Tell it,
    // but only once the code checks out (the code isn't used up), so the
    // number of rotations doesn't leak to anyone who knows the email.
    await consumeCode(input.email, "start_over", input.code, ctx, { keep: true });
    throw new SyncHttpError(400, "invalid_list", `Sign the list at key version ${keyVersion}.`, { nextKeyVersion: keyVersion });
  }
  const device = list.devices[0];
  if (!(await deviceIsFree(ctx, device.id))) throw badRequest("That device id is already in use. Make a new one.");
  await consumeCode(input.email, "start_over", input.code, ctx);

  const material: StartOverMaterial = { accountPublicKey: input.accountPublicKey, keyVersion, listBytes, listSig, wrappedRecovery: input.wrappedRecovery, envelope: input.envelope };

  if (ctx.config.startOverDelayMs > 0) {
    const startOverAt = new Date(ctx.now() + ctx.config.startOverDelayMs);
    const set = {
      accountPublicKey: material.accountPublicKey,
      keyVersion: material.keyVersion,
      deviceList: material.listBytes,
      deviceListSig: material.listSig,
      wrappedRecovery: material.wrappedRecovery,
      deviceId: device.id,
      envelopeData: material.envelope.data,
      envelopeSeed: material.envelope.seed,
      startOverAt,
      createdAt: new Date(ctx.now()),
    };
    // A fresh request replaces any pending one and resets the timer.
    await ctx.db
      .insert(syncPendingStartOver)
      .values({ accountId: account.id, ...set })
      .onConflictDoUpdate({ target: syncPendingStartOver.accountId, set });
    await notify(ctx, account.email, startOverScheduledMessage(startOverAt.getTime()));
    // The requesting device isn't in the account yet, so every current
    // (linked) device is woken to surface the cancel prompt.
    await wakeDevices(ctx, account.id, device.id);
    return { scheduled: true, startOverAt: startOverAt.getTime() };
  }
  return executeStartOver(ctx, account, material);
}

/** Wipes the relay, the transitions, the devices and any pending row, and
 * starts a new key chain at keyVersion + 1 with the given device alone.
 * Shared by the immediate path, /start-over/finalize and the cron. The
 * caller passes a freshly loaded account; the guard rejects the install if
 * the key moved since the material was signed (a linked device rotated). */
async function executeStartOver(ctx: SyncContext, account: SyncAccount, m: StartOverMaterial): Promise<JoinedResponse> {
  if (account.keyVersion + 1 !== m.keyVersion) throw keyChanged();
  const device = parseDeviceList(bytes(m.listBytes, "deviceList"), { checkKeys: false }).devices[0];
  const now = new Date(ctx.now());
  const old = await ctx.db.select({ id: syncDevices.id }).from(syncDevices).where(eq(syncDevices.accountId, account.id));
  try {
    await runBatch(ctx.db, [
      guardedAccountUpdate(ctx, account.id, "key_version", m.keyVersion, eq(syncAccounts.keyVersion, account.keyVersion), {
        accountPublicKey: m.accountPublicKey,
        keyCreatedAt: now,
        deviceList: m.listBytes,
        deviceListSig: m.listSig,
        listVersion: 1,
        needsRotation: false,
        wrappedRecovery: m.wrappedRecovery,
        prunedSeq: sql`${syncAccounts.seq}`,
        storageBytes: 0,
        recoverTokenHash: null,
        recoverExpiresAt: null,
        resetAt: now,
      }),
      ...wipeAccountData(ctx, account.id),
      ctx.db.delete(syncPendingStartOver).where(eq(syncPendingStartOver.accountId, account.id)),
      ...old.map((d) =>
        ctx.db
          .insert(syncResetDevices)
          .values({ deviceId: d.id, accountId: account.id, resetAt: now })
          .onConflictDoUpdate({ target: syncResetDevices.deviceId, set: { accountId: account.id, resetAt: now } }),
      ),
      insertDevice(ctx, account.id, device, m.envelope, now),
    ]);
  } catch (err) {
    if (isGuardFailure(err, "key_version")) throw keyChanged();
    throw err;
  }
  await notify(ctx, account.email, startedOverMessage());
  return { accountId: account.id, cursor: account.seq };
}

/** The recovering device returns once a scheduled start over's delay has
 * elapsed (D6). It proves it holds the new account key by signing, since
 * it is in no account yet. Still waiting → scheduled again; done (or the
 * cron already ran it) → the joined account; cancelled → an error. */
export async function startOverFinalize(input: { accountPublicKey: string; ts: number; sig: string }, ctx: SyncContext): Promise<StartOverFinishResponse> {
  const pub = accountKey(input.accountPublicKey);
  if (Math.abs(input.ts - ctx.now()) > SYNC_V2_LIMITS.authSkewMs) {
    throw new SyncHttpError(400, "clock_skew", "This device's clock is off. Retry with the server's time.", { serverTime: ctx.now() });
  }
  if (!(await verifyEd25519(bytes(input.sig, "sig", 64), startOverFinalizeMessage(pub, input.ts), pub))) throw invalidSignature("start over");
  const [pending] = await ctx.db.select().from(syncPendingStartOver).where(eq(syncPendingStartOver.accountPublicKey, input.accountPublicKey)).limit(1);
  if (pending) {
    if (pending.startOverAt.getTime() > ctx.now()) return { scheduled: true, startOverAt: pending.startOverAt.getTime() };
    try {
      return await executeStartOver(ctx, await loadAccount(ctx, pending.accountId), pendingMaterial(pending));
    } catch (err) {
      if (!(err instanceof SyncHttpError && err.code === "key_changed")) throw err;
      await dropStaleStartOver(ctx, pending.accountId);
      throw startOverCancelled();
    }
  }
  // No pending row: the cron may already have installed this key, in which
  // case the device is in the account and can join; otherwise a linked
  // device cancelled it.
  const [account] = await ctx.db.select().from(syncAccounts).where(eq(syncAccounts.accountPublicKey, input.accountPublicKey)).limit(1);
  if (account) return { accountId: account.id, cursor: account.seq };
  throw startOverCancelled();
}

/** A linked device cancels a scheduled start over before its delay elapses
 * (D6): the pending row is dropped and the owner and the other devices are
 * told. */
export async function cancelStartOver(claims: AccessClaims, ctx: SyncContext): Promise<void> {
  const deleted = await ctx.db.delete(syncPendingStartOver).where(eq(syncPendingStartOver.accountId, claims.accountId)).returning({ accountId: syncPendingStartOver.accountId });
  if (deleted.length === 0) throw notFound("scheduled start over");
  const account = await loadAccount(ctx, claims.accountId);
  await notify(ctx, account.email, startOverCancelledMessage());
  await wakeDevices(ctx, claims.accountId, claims.deviceId);
}

/** The cron backstop (relay.ts): runs any scheduled start over whose delay
 * has elapsed, in case the requesting device never returned. A pending row
 * that can no longer install (the account key moved, or the account is
 * gone) is dropped so it doesn't wedge the prune. */
export async function finalizeDueStartOvers(ctx: SyncContext): Promise<number> {
  const due = await ctx.db.select().from(syncPendingStartOver).where(lt(syncPendingStartOver.startOverAt, new Date(ctx.now())));
  let done = 0;
  for (const pending of due) {
    try {
      await executeStartOver(ctx, await loadAccount(ctx, pending.accountId), pendingMaterial(pending));
      done++;
    } catch (err) {
      if (err instanceof SyncHttpError && err.code === "key_changed") {
        await dropStaleStartOver(ctx, pending.accountId);
        continue;
      }
      console.error("Couldn't finalize a scheduled start over:", err);
      await ctx.db.delete(syncPendingStartOver).where(eq(syncPendingStartOver.accountId, pending.accountId));
    }
  }
  return done;
}

/** A scheduled start over whose signed list is for a key version that has
 * since moved on (a linked device rotated during the delay) can't install.
 * It's dropped, and the owner is told rather than left waiting. */
async function dropStaleStartOver(ctx: SyncContext, accountId: string): Promise<void> {
  const deleted = await ctx.db.delete(syncPendingStartOver).where(eq(syncPendingStartOver.accountId, accountId)).returning({ accountId: syncPendingStartOver.accountId });
  if (deleted.length === 0) return;
  const account = await loadAccount(ctx, accountId);
  await notify(ctx, account.email, startOverStaleMessage());
}

/** Every row an account holds besides itself, children first (there is
 * no ON DELETE CASCADE, src/db/schema.ts). */
function wipeAccountData(ctx: SyncContext, accountId: string) {
  const handoffIds = ctx.db.select({ id: syncHandoffs.id }).from(syncHandoffs).where(eq(syncHandoffs.accountId, accountId));
  return [
    ctx.db.delete(syncHandoffChunks).where(sql`${syncHandoffChunks.handoffId} IN ${handoffIds}`),
    ctx.db.delete(syncHandoffs).where(eq(syncHandoffs.accountId, accountId)),
    ctx.db.delete(syncBatches).where(eq(syncBatches.accountId, accountId)),
    ctx.db.delete(syncKeyTransitions).where(eq(syncKeyTransitions.accountId, accountId)),
    ctx.db.delete(syncLinks).where(eq(syncLinks.accountId, accountId)),
    ctx.db.delete(syncDevices).where(eq(syncDevices.accountId, accountId)),
  ];
}

// ---------------------------------------------------------------------------
// Account deletion

/** Deletes the account and everything stored for it. Needs a fresh device
 * signature, so a stolen access token alone can't do it. */
export async function deleteAccount(deviceId: string, input: { ts: number; sig: string }, audience: string, ctx: SyncContext): Promise<void> {
  const accountId = await checkDeviceSignature(ctx, deviceId, input.ts, input.sig, deleteAccountMessage(audience, deviceId, input.ts));
  await deleteAccountRows(ctx, accountId);
}

export async function deleteAccountRows(ctx: SyncContext, accountId: string) {
  const account = await loadAccount(ctx, accountId);
  await runBatch(ctx.db, [
    ...wipeAccountData(ctx, accountId),
    ctx.db.delete(syncPendingStartOver).where(eq(syncPendingStartOver.accountId, accountId)),
    ctx.db.delete(syncResetDevices).where(eq(syncResetDevices.accountId, accountId)),
    ctx.db.delete(emailCodes).where(eq(emailCodes.email, account.email)),
    ctx.db.delete(syncAccounts).where(eq(syncAccounts.id, accountId)),
  ]);
}
