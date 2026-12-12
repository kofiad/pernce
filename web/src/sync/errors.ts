// SPDX-License-Identifier: AGPL-3.0-only
import type { SyncV2ErrorCode } from "@pernce/core/syncWire";

/** An error the client is meant to see: route handlers turn it into
 * `{ error, message }` with this status (src/sync/http.ts). */
export class SyncHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: SyncV2ErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new SyncHttpError(400, "bad_request", message);
export const unauthorized = () => new SyncHttpError(401, "unauthorized", "Your session expired. Get a new token.");
export const rateLimited = () => new SyncHttpError(429, "rate_limited", "Too many attempts. Wait a few minutes and try again.");
export const invalidCode = () => new SyncHttpError(400, "invalid_code", "That code is wrong or has expired. Request a new one.");
export const invalidSignature = (what: string) => new SyncHttpError(400, "invalid_signature", `The ${what} signature doesn't check out.`);
export const invalidList = (why: string) => new SyncHttpError(400, "invalid_list", `The device list was refused: ${why}.`);
export const deviceRemoved = () => new SyncHttpError(403, "device_removed", "This device was logged out from another device.");
export const accountReset = () => new SyncHttpError(403, "account_reset", "The cloud copy was reset. Link this device again.");
export const keyChanged = () => new SyncHttpError(409, "key_changed", "The account's keys changed. Fetch them and try again.");
export const devicesChanged = () => new SyncHttpError(409, "devices_changed", "The device list changed. Fetch it and try again.");
export const seqChanged = () => new SyncHttpError(409, "seq_changed", "New changes arrived. Pull them and try again.");
export const linkExpired = () => new SyncHttpError(410, "link_expired", "This link code expired. Start again.");
export const linkTaken = () => new SyncHttpError(409, "link_taken", "Another device already used this link code.");
export const startOverCancelled = () => new SyncHttpError(409, "start_over_cancelled", "That start over was cancelled from one of your other devices.");
export const notFound = (what: string) => new SyncHttpError(404, "not_found", `No such ${what}.`);
export const quotaExceeded = () => new SyncHttpError(413, "quota_exceeded", "Your sync storage is full. Wait for older changes to expire.");
