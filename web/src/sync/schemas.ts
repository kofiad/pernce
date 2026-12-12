// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { RELAY_LIMITS } from "@pernce/core/syncBatch";

/** Request bodies for the sync v2 API. The shapes are core syncWire.ts;
 * these add the size limits. Signatures and lists are checked by the
 * services, not here. */

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** base64 of at most `maxBytes` bytes */
const b64 = (maxBytes: number) =>
  z
    .string()
    .min(1)
    .max(Math.ceil(maxBytes / 3) * 4)
    .regex(BASE64, "must be base64");

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "must be a lower-case UUID");
const linkId = z.string().regex(/^[A-Za-z0-9_-]{22}$/, "must be 16 bytes of base64url");
const ms = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const version = z.int().min(1).max(Number.MAX_SAFE_INTEGER);

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254));

const code = z.string().trim().regex(/^\d{6}$/, "must be the 6-digit code");

/** 8 devices of about 260 bytes each, with room to spare */
const signedList = { listBytes: b64(8 * 1024), listSig: b64(64) };
/** The data part holds the bundle, which grows 72 bytes a rotation: 64 KiB
 * is decades of monthly rotations. The seed part is a sealed 32 bytes. */
const envelope = z.object({ data: b64(64 * 1024), seed: b64(256) });
const wrappedRecovery = b64(64 * 1024);
const key32 = b64(32);

export const signupSchema = z.object({ email: emailSchema });

export const verifySchema = z.object({
  email: emailSchema,
  code,
  accountPublicKey: key32,
  ...signedList,
  wrappedRecovery,
  envelope,
});

export const tokenSchema = z.object({ deviceId: uuid, ts: ms, sig: b64(64) });

export const deleteAccountSchema = z.object({ ts: ms, sig: b64(64) });

export const keysQuerySchema = z.object({ from: z.coerce.number().int().min(0).default(0) });

export const signedListSchema = z.object(signedList);

export const headSchema = z.object({ keyVersion: version, chainHead: b64(32), appliedSeq: z.int().min(0), stateDigest: b64(128), sig: b64(64) });

/** An Expo push token, `ExponentPushToken[...]` or `ExpoPushToken[...]`, or
 * null to clear it (#32). The server never parses it; it only hands it back
 * to Expo. */
export const pushTokenSchema = z.object({
  token: z
    .string()
    .regex(/^Expo(nent)?PushToken\[[A-Za-z0-9._-]+\]$/, "must be an Expo push token")
    .max(200)
    .nullable(),
});

export const rotateSchema = z.object({
  fromVersion: version,
  pulledSeq: z.int().min(0),
  transitionBytes: b64(512),
  transition: b64(64),
  accountPublicKey: key32,
  ...signedList,
  envelopes: z.array(envelope.extend({ deviceId: uuid })).min(1).max(8),
  wrappedRecovery,
  newRecoveryKey: z.boolean().default(false),
});

const linkRequest = z.object({
  deviceId: uuid,
  name: z.string().min(1).max(200),
  platform: z.enum(["ios", "android", "web"]),
  signPub: key32,
  boxPub: key32,
  adminPub: key32,
  replaces: uuid.nullable(),
});

export const createLinkSchema = z.object({ linkId, req: linkRequest, mac: b64(32) });
export const createOfferSchema = z.object({ linkId });
export const joinLinkSchema = z.object({ req: linkRequest, mac: b64(32) });
export const pollLinkSchema = z.object({ pollToken: z.string().min(1).max(100) });
export const approveLinkSchema = z.object({ ...signedList, envelope, tag: b64(32) });
export const linkIdParam = linkId;

export const recoverSchema = z.object({ email: emailSchema });
export const recoverConfirmSchema = z.object({ email: emailSchema, code });
export const recoverFinishSchema = z.object({ recoverToken: z.string().min(1).max(100), ...signedList, envelope });

export const startOverSchema = z.object({ email: emailSchema });
export const startOverFinishSchema = z.object({
  email: emailSchema,
  code,
  accountPublicKey: key32,
  ...signedList,
  wrappedRecovery,
  envelope,
});
export const startOverFinalizeSchema = z.object({ accountPublicKey: key32, ts: ms, sig: b64(64) });

export const postBatchSchema = z.object({ keyVersion: version, ciphertext: b64(RELAY_LIMITS.batchBytes) });

export const pullQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(RELAY_LIMITS.pullBatches).default(RELAY_LIMITS.pullBatches),
});

export const createHandoffSchema = z.object({
  handoffId: uuid,
  targetDeviceId: uuid,
  keyVersion: version,
  sealedDesc: b64(1024),
  size: z.int().min(1).max(RELAY_LIMITS.handoffBytes),
  chunks: z.int().min(1).max(Math.ceil(RELAY_LIMITS.handoffBytes / RELAY_LIMITS.handoffChunkBytes)),
});

export const handoffChunkSchema = z.object({ data: b64(RELAY_LIMITS.handoffChunkBytes) });
export const uuidParam = uuid;
export const chunkParam = z.coerce.number().int().min(0).max(1000);
