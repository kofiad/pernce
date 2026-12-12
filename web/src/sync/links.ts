// SPDX-License-Identifier: AGPL-3.0-only
import { and, eq, isNull, lt } from "drizzle-orm";
import { bytesEqual, fromBase64 } from "@pernce/core/bytes";
import { diffDeviceLists, SYNC_V2_LIMITS } from "@pernce/core/syncKeys";
import { type LinkPollResponse, type LinkRequestWire, type LinkStatusResponse, type PollTokenResponse } from "@pernce/core/syncWire";
import { syncLinks } from "../db/schema";
import { runBatch } from "../db/batch";
import { createRateLimiter } from "../lib/rate-limit";
import type { SyncContext } from "./context";
import {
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
} from "./common";
import { insertDevice } from "./accounts";
import { deviceLinkedMessage } from "./email";
import { SyncHttpError, badRequest, devicesChanged, invalidList, keyChanged, linkExpired, linkTaken, notFound, rateLimited } from "./errors";
import type { AccessClaims } from "./tokens";
import { hashOpaqueToken, newOpaqueToken } from "./tokens";

/** Linking a new device by QR code (docs/sync-v2-plan.md 4.4). The server
 * relays a request, an approval and an envelope. It can't forge any of
 * them: the request carries a MAC and the approval a tag, both keyed by
 * the secret in the QR code, which the server never sees; and the list is
 * signed by the account key. */

// Unauthenticated writes, per IP (see lib/rate-limit.ts).
const linkLimiter = createRateLimiter("sync-link", { windowMs: 10 * 60 * 1000, max: 20 });

type Approval = {
  accountId: string;
  accountEmail: string;
  accountPublicKey: string;
  keyVersion: number;
  listBytes: string;
  listSig: string;
  envelope: { data: string; seed: string };
  tag: string;
};

async function liveLink(ctx: SyncContext, id: string) {
  const [link] = await ctx.db.select().from(syncLinks).where(eq(syncLinks.id, id)).limit(1);
  if (!link) throw notFound("link");
  if (link.expiresAt.getTime() < ctx.now()) throw linkExpired();
  return link;
}

/** The request as stored, normalized the way the device list will hold it. */
function requestJson(req: LinkRequestWire): string {
  return JSON.stringify(req);
}

function limitIp(ip: string) {
  if (linkLimiter.isLimited(ip)) throw rateLimited();
  linkLimiter.hit(ip);
}

async function newPollToken(): Promise<{ pollToken: string; hash: string }> {
  const pollToken = newOpaqueToken();
  return { pollToken, hash: hashOpaqueToken(pollToken) };
}

/** Mode 1: the new device posts its request, then shows the QR code. */
export async function createLinkRequest(input: { linkId: string; req: LinkRequestWire; mac: string }, ip: string, ctx: SyncContext): Promise<PollTokenResponse> {
  limitIp(ip);
  const { pollToken, hash } = await newPollToken();
  const inserted = await ctx.db
    .insert(syncLinks)
    .values({
      id: input.linkId,
      kind: "request",
      pollTokenHash: hash,
      request: requestJson(input.req),
      mac: input.mac,
      expiresAt: new Date(ctx.now() + SYNC_V2_LIMITS.linkTtlMs),
    })
    .onConflictDoNothing()
    .returning({ id: syncLinks.id });
  if (inserted.length === 0) throw linkTaken();
  return { pollToken };
}

/** Mode 2: a linked device opens an offer, then shows the QR code. */
export async function createOffer(claims: AccessClaims, linkId: string, ctx: SyncContext): Promise<void> {
  const inserted = await ctx.db
    .insert(syncLinks)
    .values({ id: linkId, kind: "offer", accountId: claims.accountId, expiresAt: new Date(ctx.now() + SYNC_V2_LIMITS.linkTtlMs) })
    .onConflictDoNothing()
    .returning({ id: syncLinks.id });
  if (inserted.length === 0) throw linkTaken();
}

/** Mode 2: the new device scanned the offer and joins it. Only the first
 * join counts; a second gets link_taken. */
export async function joinOffer(linkId: string, input: { req: LinkRequestWire; mac: string }, ip: string, ctx: SyncContext): Promise<PollTokenResponse> {
  limitIp(ip);
  const link = await liveLink(ctx, linkId);
  if (link.kind !== "offer") throw notFound("link offer");
  const { pollToken, hash } = await newPollToken();
  const [joined] = await ctx.db
    .update(syncLinks)
    .set({ request: requestJson(input.req), mac: input.mac, pollTokenHash: hash })
    .where(and(eq(syncLinks.id, linkId), isNull(syncLinks.request)))
    .returning({ id: syncLinks.id });
  if (!joined) throw linkTaken();
  return { pollToken };
}

/** What the approving device needs: the request and its MAC, once there
 * is one. Any linked device may read a request by its id (mode 1: the id
 * comes from the QR code); an offer only by its own account. */
export async function linkStatus(claims: AccessClaims, linkId: string, ctx: SyncContext): Promise<LinkStatusResponse> {
  const link = await liveLink(ctx, linkId);
  if (link.kind === "offer" && link.accountId !== claims.accountId) throw notFound("link");
  if (link.approvedAt) throw linkTaken();
  if (!link.request || !link.mac) return { status: "open" };
  return { status: "requested", req: JSON.parse(link.request) as LinkRequestWire, mac: link.mac };
}

/** The approving device adds the requested device: a list one version up,
 * the same key version, signed with the current key, adding exactly the
 * stored request's device and optionally removing others (which sets
 * needs_rotation). One approval per link. */
export async function approveLink(
  claims: AccessClaims,
  linkId: string,
  input: { listBytes: string; listSig: string; envelope: { data: string; seed: string }; tag: string },
  ctx: SyncContext,
): Promise<{ listVersion: number }> {
  const link = await liveLink(ctx, linkId);
  if (link.kind === "offer" && link.accountId !== claims.accountId) throw notFound("link");
  if (link.approvedAt) throw linkTaken();
  if (!link.request) throw badRequest("Nobody has joined this link yet.");
  const req = JSON.parse(link.request) as LinkRequestWire;

  const account = await loadAccount(ctx, claims.accountId);
  const { list, listBytes, listSig } = await checkSignedList(ctx, input, currentAccountKey(account));
  if (list.keyVersion !== account.keyVersion) throw keyChanged();
  if (list.listVersion !== account.listVersion + 1) throw devicesChanged();
  const change = diffDeviceLists(currentList(account), list);
  if (change.changed.length || change.added.length !== 1) throw invalidList("approve adds exactly the requested device");
  const added = change.added[0];
  const same =
    added.id === req.deviceId &&
    added.name === req.name &&
    added.platform === req.platform &&
    bytesEqual(added.signPub, fromBase64(req.signPub)) &&
    bytesEqual(added.boxPub, fromBase64(req.boxPub)) &&
    bytesEqual(added.adminPub, fromBase64(req.adminPub));
  if (!same) throw invalidList("the added device isn't the one that asked to link");
  const removedIds = change.removed.map((d) => d.id);
  if (removedIds.includes(claims.deviceId)) throw invalidList("the approving device can't remove itself");
  if (!(await deviceIsFree(ctx, added.id))) throw badRequest("That device id is already in use.");

  const now = new Date(ctx.now());
  const approval: Approval = {
    accountId: account.id,
    accountEmail: account.email,
    accountPublicKey: account.accountPublicKey,
    keyVersion: account.keyVersion,
    listBytes,
    listSig,
    envelope: input.envelope,
    tag: input.tag,
  };
  try {
    await runBatch(ctx.db, [
      guardedAccountUpdate(ctx, account.id, "list_version", list.listVersion, versionsUnchanged(account), {
        deviceList: listBytes,
        deviceListSig: listSig,
        ...(removedIds.length ? { needsRotation: true } : {}),
      }),
      ...deleteDeviceRows(ctx, account.id, removedIds),
      // A new device always needs history: the approve files its handoff request (4.11).
      insertDevice(ctx, account.id, added, input.envelope, now, { handoffRequestedAt: now }),
      // Conditional on not being approved yet; if another approval got there
      // first, this matches nothing and the guard below rolls back.
      ctx.db
        .update(syncLinks)
        .set({ approvedAt: now, accountId: account.id, approval: JSON.stringify(approval), expiresAt: new Date(now.getTime() + SYNC_V2_LIMITS.linkTtlMs) })
        .where(and(eq(syncLinks.id, linkId), isNull(syncLinks.approvedAt))),
    ]);
  } catch (err) {
    if (isGuardFailure(err, "list_version")) throw devicesChanged();
    // The device id is already taken: another approval of this link won.
    if (isUniqueFailure(err)) throw linkTaken();
    throw err;
  }
  const [stored] = await ctx.db.select({ accountId: syncLinks.accountId }).from(syncLinks).where(eq(syncLinks.id, linkId));
  if (stored?.accountId !== account.id) throw new SyncHttpError(409, "link_taken", "Another device already approved this link.");
  await notify(ctx, account.email, deviceLinkedMessage(added.name));
  return { listVersion: list.listVersion };
}

/** The new device polls with its poll token. After approval it gets
 * everything it checks with the QR secret, and the account's email from
 * the server's own records. */
export async function pollLink(linkId: string, pollToken: string, ctx: SyncContext): Promise<LinkPollResponse> {
  const link = await liveLink(ctx, linkId);
  if (!link.pollTokenHash || link.pollTokenHash !== hashOpaqueToken(pollToken)) throw notFound("link");
  if (!link.approvedAt || !link.approval) return { status: "pending" };
  const a = JSON.parse(link.approval) as Approval;
  return {
    status: "approved",
    accountId: a.accountId,
    accountEmail: a.accountEmail,
    accountPublicKey: a.accountPublicKey,
    keyVersion: a.keyVersion,
    listBytes: a.listBytes,
    listSig: a.listSig,
    envelope: a.envelope,
    tag: a.tag,
  };
}

/** Daily cleanup of expired links. */
export const pruneLinks = (ctx: SyncContext) => ctx.db.delete(syncLinks).where(lt(syncLinks.expiresAt, new Date(ctx.now()))).returning({ id: syncLinks.id });
