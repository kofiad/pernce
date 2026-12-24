// SPDX-License-Identifier: AGPL-3.0-only
import { sql } from "drizzle-orm";
import { notifyChange } from "../../data/changes";
import type { DB } from "../../data/db";
import { SyncV2Error } from "./api";
import { postHead, rotate, rotationDue } from "./account";
import { nowOf, type V2Context } from "./context";
import { fromBase64, parseDeviceList } from "@pernce/core";
import { answerHandoff, askForHandoff, drainOutbox, everyoneWaits, fillOutbox, importHandoff, keepAskingForHandoff, pullAll, stopWaitingIfAlone } from "./relay";
import { HandoffTooBig } from "./snapshot";
import { getTrust, getV2Account, getV2State, handoffWanted, recordV2Result, setV2State, setUntrusted } from "./store";
import { adoptKeys, DeviceOut, KeysExpired, KeysUntrusted, requireTrust } from "./trust";

/** One sync v2 run (docs/sync-v2-plan.md 4.5, 4.10, 4.11): pull and merge,
 * answer other devices' handoff requests and import this device's own,
 * push the outbox in batches, then, in the foreground on a device that can
 * open the account key without a prompt (the web), rotate if a rotation is
 * due. Phones get `rotation` back and fold it into the next sensitive
 * action, or ask (4.5). The background task never rotates. */

export type V2SyncResult =
  | { ok: true; pulled: number; pushed: number; rejected: number; rotation: "needs_rotation" | "monthly" | null; handoffs: number }
  | { ok: false; error: string };

export async function runSyncV2(ctx: V2Context, opts: { foreground: boolean }): Promise<V2SyncResult> {
  const state = getV2State(ctx.db);
  if (state !== "on" && !(state === "keys_expired" && opts.foreground && ctx.secrets.admin.silent)) {
    return { ok: false, error: state ? `Sync is paused (${state}).` : "Sync is off." };
  }
  try {
    const result = await syncOnce(ctx, opts);
    recordV2Result(ctx.db, null);
    notifyChange();
    return result;
  } catch (e) {
    rollBackLeftover(ctx.db);
    const error = describe(ctx, e);
    try {
      recordV2Result(ctx.db, error);
    } catch {
      // the database is failing; the sync's own error says more
    }
    notifyChange();
    return { ok: false, error };
  }
}

async function syncOnce(ctx: V2Context, opts: { foreground: boolean }): Promise<Extract<V2SyncResult, { ok: true }>> {
  const secrets = await ctx.secrets.getDevice();
  if (!secrets) {
    setV2State(ctx.db, "needs_link");
    throw new Error("This device's sync keys are gone. Link it again.");
  }
  if (getV2State(ctx.db) === "keys_expired") {
    // A silent foreground device renews the expired list by rotating.
    await rotate(ctx, { reason: "Renew your sync keys" });
    setV2State(ctx.db, "on");
  }
  let pulled = await pullAll(ctx, secrets);
  let handoffs = 0;
  let unanswered: { target: string; error: unknown } | null = null;
  const page = pulled.page;
  // A device waiting for a handoff doesn't trust its own state enough to
  // hand it to another (two diverged devices would swap states), unless
  // nobody is left who could do better.
  if (page && !pulled.gap && !pulled.expired && (!handoffWanted(ctx.db) || everyoneWaits(ctx.db, page))) {
    for (const target of page.handoffRequests) {
      if (target === secrets.deviceId) continue;
      try {
        if (await answerHandoff(ctx, secrets, pulled.bundle, target)) handoffs++;
      } catch (error) {
        // Reported at the end: this device's own changes still go out (#87).
        unanswered ??= { target, error };
      }
    }
  }
  stopWaitingIfAlone(ctx.db);
  if (await importHandoff(ctx, secrets, pulled.bundle)) {
    const again = await pullAll(ctx, secrets);
    pulled = { ...again, applied: again.applied + pulled.applied, rejected: again.rejected + pulled.rejected };
  } else if (page) {
    await keepAskingForHandoff(ctx, secrets, page);
  }
  // Another device holds a different state at the same seq (4.12). Only
  // one side re-syncs, the one with the higher id, so the two never just
  // swap; it takes a handoff from whichever device answers.
  const divergent = pulled.divergent;
  if (divergent.some((id) => secrets.deviceId > id)) await askForHandoff(ctx);

  const tooLarge = fillOutbox(ctx.db, secrets.deviceId);
  let pushed = 0;
  let bundle = pulled.bundle;
  try {
    pushed = await drainOutbox(ctx, secrets, bundle);
  } catch (e) {
    if (!(e instanceof SyncV2Error && e.code === "key_changed")) throw e;
    bundle = await adoptKeys(ctx, secrets, await ctx.api.keys(requireTrust(ctx).keyVersion));
    pushed = await drainOutbox(ctx, secrets, bundle);
  }

  const last = pulled.page;
  let rotation = last ? rotationDue(last, nowOf(ctx)) : null;
  if (rotation && opts.foreground && ctx.secrets.admin.silent) {
    await rotate(ctx, { reason: "Renew your sync keys" });
    rotation = null;
  }
  await postHead(ctx, secrets);
  if (tooLarge > 0) throw new Error(`${tooLarge} change${tooLarge === 1 ? " is" : "s are"} too large to sync (very long notes?).`);
  if (unanswered) {
    if (!(unanswered.error instanceof HandoffTooBig)) throw unanswered.error;
    throw new Error(`This device's data is too large to send to ${deviceName(ctx, unanswered.target)}. Your changes still sync.`);
  }
  if (pulled.expired) throw new Error("This device was away too long. It's catching up from another device.");
  if (pulled.gap) throw new Error("Some changes from another device are missing. Retrying.");
  if (divergent.length > 0) {
    const names = divergent.map((id) => deviceName(ctx, id));
    throw new Error(
      divergent.some((id) => secrets.deviceId > id)
        ? `The synced data on this device differs from ${names.join(", ")}. Fetching a fresh copy from another device.`
        : `The synced data on ${names.join(", ")} differs from this device. It's fetching a fresh copy.`,
    );
  }
  return { ok: true, pulled: pulled.applied, pushed, rejected: pulled.rejected, rotation, handoffs };
}

function deviceName(ctx: V2Context, id: string): string {
  try {
    const trust = getTrust(ctx.db);
    const d = trust && parseDeviceList(fromBase64(trust.listBytes)).devices.find((x) => x.id === id);
    if (d) return d.name;
  } catch {
    // fall through
  }
  return "another device";
}

function describe(ctx: V2Context, e: unknown): string {
  if (e instanceof KeysUntrusted || e instanceof KeysExpired || e instanceof DeviceOut) return e.message;
  if (e instanceof SyncV2Error) {
    if (e.code === "device_removed" || e.code === "account_reset") {
      setV2State(ctx.db, e.code === "device_removed" ? "removed" : "account_reset");
      setUntrusted(ctx.db, null);
      return e.message;
    }
    if (e.code === "network") return "Offline. Changes will sync when you're back online.";
    return e.message;
  }
  const parts: string[] = [];
  for (let c: unknown = e; c != null && parts.length < 5; c = c instanceof Error ? c.cause : null) {
    const message = (c instanceof Error ? c.message : String(c)).trim();
    if (message && !parts.includes(message)) parts.push(message);
  }
  return parts.join(": ") || "Unknown error";
}

function rollBackLeftover(db: DB) {
  try {
    db.run(sql`rollback`);
  } catch {
    // no transaction was open
  }
}

/** For the screens: is this device linked to an account at all? */
export const isLinked = (db: DB) => getV2Account(db) !== null;
