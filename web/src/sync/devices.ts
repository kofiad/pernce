// SPDX-License-Identifier: AGPL-3.0-only
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { bytesEqual } from "@pernce/core/bytes";
import { STATE_DIGEST_BYTES } from "@pernce/core/syncDigest";
import { diffDeviceLists, headReportMessage, parseTransition, SYNC_V2_LIMITS, type KeyTransition } from "@pernce/core/syncKeys";
import { type DevicesResponse, type HeadReportWire, type HeadRequest, type KeysResponse, type RotateRequest } from "@pernce/core/syncWire";
import { syncAccounts, syncDevices, syncKeyTransitions, type SyncDevice } from "../db/schema";
import { runBatch } from "../db/batch";
import type { SyncContext } from "./context";
import {
  accountKey,
  checkSignedList,
  currentAccountKey,
  currentList,
  deleteDeviceRows,
  guardedAccountUpdate,
  isGuardFailure,
  loadAccount,
  notify,
  versionsUnchanged,
} from "./common";
import { deviceRemovedMessage, recoveryKeyChangedMessage } from "./email";
import { badRequest, devicesChanged, invalidList, invalidSignature, keyChanged, seqChanged } from "./errors";
import { bytes, verifyEd25519 } from "./signatures";
import type { AccessClaims } from "./tokens";

/** The device list, removal, head reports and key rotation
 * (docs/sync-v2-plan.md 4.5). The list rules here are the server's half of
 * the security: every accepted list is signed by the account key and
 * differs from the current one only as its endpoint allows. */

export function headOf(d: SyncDevice): HeadReportWire | null {
  return d.headKeyVersion !== null && d.headChain && d.headSig && d.headAppliedSeq !== null && d.headDigest
    ? { deviceId: d.id, keyVersion: d.headKeyVersion, chainHead: d.headChain, appliedSeq: d.headAppliedSeq, stateDigest: d.headDigest, sig: d.headSig }
    : null;
}

async function deviceRows(ctx: SyncContext, accountId: string) {
  return ctx.db.select().from(syncDevices).where(eq(syncDevices.accountId, accountId));
}

export async function getKeys(claims: AccessClaims, from: number, ctx: SyncContext): Promise<KeysResponse> {
  const account = await loadAccount(ctx, claims.accountId);
  const devices = await deviceRows(ctx, account.id);
  const own = devices.find((d) => d.id === claims.deviceId);
  const transitions = await ctx.db
    .select()
    .from(syncKeyTransitions)
    .where(and(eq(syncKeyTransitions.accountId, account.id), gt(syncKeyTransitions.toVersion, from)))
    .orderBy(asc(syncKeyTransitions.toVersion));
  return {
    accountPublicKey: account.accountPublicKey,
    keyVersion: account.keyVersion,
    listVersion: account.listVersion,
    needsRotation: account.needsRotation,
    keyCreatedAt: account.keyCreatedAt.getTime(),
    listBytes: account.deviceList,
    listSig: account.deviceListSig,
    envelope: own ? { data: own.envelopeData, seed: own.envelopeSeed } : null,
    transitions: transitions.map((t) => ({ transitionBytes: t.transitionBytes, sig: t.sig })),
    heads: devices.map(headOf).filter((h) => h !== null),
  };
}

export async function getDevices(claims: AccessClaims, ctx: SyncContext): Promise<DevicesResponse> {
  const account = await loadAccount(ctx, claims.accountId);
  const devices = await deviceRows(ctx, account.id);
  return {
    listBytes: account.deviceList,
    listSig: account.deviceListSig,
    devices: devices.map((d) => ({ id: d.id, lastSeenAt: d.lastSeenAt?.getTime() ?? null, head: headOf(d) })),
  };
}

type ListChangeKind = "remove" | "leave";

/** devices/remove (other devices) and devices/leave (this one): a list
 * with the same key version, one version up, signed with the current
 * account key. Both set needs_rotation. */
export async function changeDevices(kind: ListChangeKind, claims: AccessClaims, wire: { listBytes: string; listSig: string }, ctx: SyncContext): Promise<{ listVersion: number }> {
  const account = await loadAccount(ctx, claims.accountId);
  const { list, listBytes, listSig } = await checkSignedList(ctx, wire, currentAccountKey(account));
  const before = currentList(account);
  if (list.listVersion !== account.listVersion + 1) throw devicesChanged();
  if (list.keyVersion !== account.keyVersion) throw invalidList("it must keep the key version");
  const change = diffDeviceLists(before, list);
  if (change.added.length || change.changed.length) throw invalidList("only removals are allowed here");
  const removedIds = change.removed.map((d) => d.id);
  if (kind === "remove" && (removedIds.length === 0 || removedIds.includes(claims.deviceId))) throw invalidList("remove one or more other devices, never this one");
  if (kind === "leave" && (removedIds.length !== 1 || removedIds[0] !== claims.deviceId)) throw invalidList("leave removes this device only");

  try {
    await runBatch(ctx.db, [
      guardedAccountUpdate(ctx, account.id, "list_version", list.listVersion, versionsUnchanged(account), {
        deviceList: listBytes,
        deviceListSig: listSig,
        needsRotation: true,
      }),
      ...deleteDeviceRows(ctx, account.id, removedIds),
    ]);
  } catch (err) {
    if (isGuardFailure(err, "list_version")) throw devicesChanged();
    throw err;
  }
  await notify(ctx, account.email, deviceRemovedMessage(change.removed.map((d) => d.name)));
  return { listVersion: list.listVersion };
}

/** Stores (or clears, with null) this device's Expo push token, so other
 * devices can silently wake it after they store a batch (#32). A token
 * belongs to one install: any other device row holding it (the app
 * reinstalled and linked again, maybe to another account) lets it go. */
export async function setPushToken(claims: AccessClaims, token: string | null, ctx: SyncContext): Promise<void> {
  if (token !== null) {
    await ctx.db
      .update(syncDevices)
      .set({ pushToken: null })
      .where(and(eq(syncDevices.pushToken, token), sql`${syncDevices.id} <> ${claims.deviceId}`));
  }
  await ctx.db.update(syncDevices).set({ pushToken: token }).where(eq(syncDevices.id, claims.deviceId));
}

/** Stores this device's signed view of the key chain (fork detection, 4.5)
 * and of the state at a relay seq (the state digest, 4.12). */
export async function postHead(claims: AccessClaims, input: HeadRequest, ctx: SyncContext): Promise<void> {
  const account = await loadAccount(ctx, claims.accountId);
  if (input.keyVersion > account.keyVersion) throw badRequest("That key version doesn't exist yet.");
  if (input.appliedSeq > account.seq) throw badRequest("That seq doesn't exist yet.");
  const [device] = await ctx.db.select().from(syncDevices).where(eq(syncDevices.id, claims.deviceId)).limit(1);
  if (!device) throw badRequest("Unknown device.");
  const chainHead = bytes(input.chainHead, "chainHead", 32);
  const stateDigest = bytes(input.stateDigest, "stateDigest", STATE_DIGEST_BYTES);
  const message = headReportMessage({ deviceId: claims.deviceId, keyVersion: input.keyVersion, chainHead, appliedSeq: input.appliedSeq, stateDigest });
  if (!(await verifyEd25519(bytes(input.sig, "sig", 64), message, bytes(device.signPublicKey, "signPublicKey", 32)))) throw invalidSignature("head report");
  await ctx.db
    .update(syncDevices)
    .set({ headKeyVersion: input.keyVersion, headChain: input.chainHead, headAppliedSeq: input.appliedSeq, headDigest: input.stateDigest, headSig: input.sig })
    .where(eq(syncDevices.id, claims.deviceId));
}

/** Key version v → v+1 (4.5). Conditional on the key version, the list
 * version and the account's seq, so nothing can be pushed under v after
 * the cutoff was fixed, and two rotations can't both win. */
export async function rotate(claims: AccessClaims, input: RotateRequest, ctx: SyncContext): Promise<{ keyVersion: number }> {
  const account = await loadAccount(ctx, claims.accountId);
  if (input.fromVersion !== account.keyVersion) throw keyChanged();
  if (input.pulledSeq !== account.seq) throw seqChanged();

  const transitionBytes = bytes(input.transitionBytes, "transitionBytes");
  let t: KeyTransition;
  try {
    t = parseTransition(transitionBytes);
  } catch (err) {
    throw badRequest(`transitionBytes: ${(err as Error).message}`);
  }
  if (!(await verifyEd25519(bytes(input.transition, "transition", 64), transitionBytes, currentAccountKey(account)))) throw invalidSignature("transition");
  const newPub = accountKey(input.accountPublicKey);
  if (t.fromVersion !== account.keyVersion || t.toVersion !== account.keyVersion + 1) throw badRequest("The transition must go from the current key version to the next.");
  if (!bytesEqual(t.newPub, newPub)) throw badRequest("The transition's new key isn't accountPublicKey.");
  if (Number(t.cutoffHlc.slice(0, 13)) > ctx.now() + SYNC_V2_LIMITS.cutoffAheadMs) throw badRequest("The transition's cutoff is in the future.");
  // The digest commits to the state at this seq; devices check it (4.12).
  if (t.seq !== input.pulledSeq) throw badRequest("The transition's seq isn't pulledSeq.");

  const { list, listBytes, listSig } = await checkSignedList(ctx, input, newPub);
  if (list.listVersion !== account.listVersion + 1) throw devicesChanged();
  if (t.listVersion !== list.listVersion) throw badRequest("The transition's list version doesn't match the list.");
  if (list.keyVersion !== t.toVersion) throw invalidList("it must be at the new key version");
  const change = diffDeviceLists(currentList(account), list);
  if (change.added.length || change.removed.length || change.changed.length) throw invalidList("a rotation never adds or removes a device");
  const ids = list.devices.map((d) => d.id).sort();
  const envIds = input.envelopes.map((e) => e.deviceId).sort();
  if (ids.length !== envIds.length || ids.some((id, i) => id !== envIds[i])) throw badRequest("Send one envelope for each device in the list.");

  const expect = and(versionsUnchanged(account), eq(syncAccounts.seq, account.seq));
  try {
    await runBatch(ctx.db, [
      guardedAccountUpdate(ctx, account.id, "key_version", t.toVersion, expect, {
        accountPublicKey: input.accountPublicKey,
        keyCreatedAt: new Date(ctx.now()),
        deviceList: listBytes,
        deviceListSig: listSig,
        listVersion: list.listVersion,
        needsRotation: false,
        wrappedRecovery: input.wrappedRecovery,
      }),
      ctx.db.insert(syncKeyTransitions).values({ accountId: account.id, toVersion: t.toVersion, transitionBytes: input.transitionBytes, sig: input.transition }),
      ...input.envelopes.map((e) =>
        ctx.db
          .update(syncDevices)
          .set({ envelopeData: e.data, envelopeSeed: e.seed })
          .where(and(eq(syncDevices.id, e.deviceId), eq(syncDevices.accountId, account.id))),
      ),
    ]);
  } catch (err) {
    if (isGuardFailure(err, "key_version")) {
      const now = await loadAccount(ctx, account.id);
      if (now.keyVersion !== account.keyVersion) throw keyChanged();
      if (now.seq !== account.seq) throw seqChanged();
      throw devicesChanged();
    }
    throw err;
  }
  if (input.newRecoveryKey) await notify(ctx, account.email, recoveryKeyChangedMessage());
  return { keyVersion: t.toVersion };
}
