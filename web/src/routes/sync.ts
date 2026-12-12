// SPDX-License-Identifier: AGPL-3.0-only
import { Hono, type Context } from "hono";
import { audienceFor, cancelStartOver, deleteAccount, recover, recoverConfirm, recoverFinish, signup, startOver, startOverFinalize, startOverFinish, token, verify } from "../sync/accounts";
import { changeDevices, getDevices, getKeys, postHead, rotate, setPushToken } from "../sync/devices";
import { readBody, readQuery, requireDevice, syncRoute, type ClientIp } from "../sync/http";
import { approveLink, createLinkRequest, createOffer, joinOffer, linkStatus, pollLink } from "../sync/links";
import { completeHandoff, createHandoff, deleteHandoff, getHandoffChunk, listHandoffs, postBatch, pullBatches, putHandoffChunk, requestHandoff } from "../sync/relay";
import {
  approveLinkSchema,
  chunkParam,
  createHandoffSchema,
  createLinkSchema,
  createOfferSchema,
  deleteAccountSchema,
  handoffChunkSchema,
  headSchema,
  joinLinkSchema,
  keysQuerySchema,
  linkIdParam,
  pollLinkSchema,
  postBatchSchema,
  pullQuerySchema,
  pushTokenSchema,
  recoverConfirmSchema,
  recoverFinishSchema,
  recoverSchema,
  rotateSchema,
  signedListSchema,
  signupSchema,
  startOverFinalizeSchema,
  startOverFinishSchema,
  startOverSchema,
  tokenSchema,
  uuidParam,
  verifySchema,
} from "../sync/schemas";
import { badRequest } from "../sync/errors";
import type { HonoEnv } from "../types";
import { methods } from "./methods";
import type { z } from "zod";
import { rateLimitKey } from "../middleware/rateLimit";

/** The sync v2 API, mounted at /api/sync (docs/sync-v2-plan.md, section
 * 5). Devices authenticate with access tokens from POST /token, which they
 * get by signing; the handlers that need one call requireDevice(). The rest
 * (account creation, the new device's side of linking, recovery and start
 * over) are public and rate limited. */
export function syncRoutes(clientIp: ClientIp) {
  const sync = new Hono<HonoEnv>();
  const ctx = (c: Context<HonoEnv>) => c.var.getCtx();
  // Only the rate limiters use it: an IPv6 caller counts by its /64.
  const ip = (c: Context<HonoEnv>) => rateLimitKey(clientIp(c.req.raw.headers));
  const param = <S extends z.ZodType>(c: Context<HonoEnv>, name: string, schema: S): z.output<S> => {
    const parsed = schema.safeParse(c.req.param(name));
    if (!parsed.success) throw badRequest(`Bad ${name} in the path.`);
    return parsed.data;
  };
  const accepted = (c: Context<HonoEnv>) => c.json({ ok: true }, 202);

  // ---- account, auth, recovery, start over (public) ----

  /** Always 202: a code, or an "already have an account" email. Next: /verify. */
  methods(sync, "/signup", {
    POST: syncRoute(async (c) => {
      await signup((await readBody(c, signupSchema)).email, ip(c), ctx(c));
      return accepted(c);
    }),
  });
  /** Creates the account and its first device. */
  methods(sync, "/verify", { POST: syncRoute(async (c) => verify(await readBody(c, verifySchema), ctx(c))) });
  /** A device-signed timestamp for a 15-minute access token. */
  methods(sync, "/token", {
    POST: syncRoute(async (c) => token(await readBody(c, tokenSchema), audienceFor(ctx(c), c.req.url), ctx(c))),
  });
  methods(sync, "/recover", {
    POST: syncRoute(async (c) => {
      await recover((await readBody(c, recoverSchema)).email, ip(c), ctx(c));
      return accepted(c);
    }),
  });
  methods(sync, "/recover/confirm", {
    POST: syncRoute(async (c) => {
      const { email, code } = await readBody(c, recoverConfirmSchema);
      return recoverConfirm(email, code, ctx(c));
    }),
  });
  methods(sync, "/recover/finish", { POST: syncRoute(async (c) => recoverFinish(await readBody(c, recoverFinishSchema), ctx(c))) });
  methods(sync, "/start-over", {
    POST: syncRoute(async (c) => {
      await startOver((await readBody(c, startOverSchema)).email, ip(c), ctx(c));
      return accepted(c);
    }),
  });
  methods(sync, "/start-over/finish", { POST: syncRoute(async (c) => startOverFinish(await readBody(c, startOverFinishSchema), ctx(c))) });
  /** The recovering device returns once the delay has elapsed (D6). */
  methods(sync, "/start-over/finalize", { POST: syncRoute(async (c) => startOverFinalize(await readBody(c, startOverFinalizeSchema), ctx(c))) });
  /** A linked device cancels a scheduled start over (D6). */
  methods(sync, "/start-over/cancel", {
    POST: syncRoute(async (c) => {
      await cancelStartOver(await requireDevice(c), ctx(c));
    }),
  });

  /** Deletes the account and everything stored for it; needs a fresh
   * device signature in the body. */
  methods(sync, "/account", {
    DELETE: syncRoute(async (c) => {
      const claims = await requireDevice(c);
      await deleteAccount(claims.deviceId, await readBody(c, deleteAccountSchema), audienceFor(ctx(c), c.req.url), ctx(c));
    }),
  });

  // ---- keys and devices ----

  methods(sync, "/keys", {
    GET: syncRoute(async (c) => getKeys(await requireDevice(c), readQuery(c, keysQuerySchema).from, ctx(c))),
  });
  methods(sync, "/devices", { GET: syncRoute(async (c) => getDevices(await requireDevice(c), ctx(c))) });
  methods(sync, "/devices/remove", {
    POST: syncRoute(async (c) => changeDevices("remove", await requireDevice(c), await readBody(c, signedListSchema), ctx(c))),
  });
  methods(sync, "/devices/leave", {
    POST: syncRoute(async (c) => changeDevices("leave", await requireDevice(c), await readBody(c, signedListSchema), ctx(c))),
  });
  methods(sync, "/devices/head", {
    POST: syncRoute(async (c) => {
      await postHead(await requireDevice(c), await readBody(c, headSchema), ctx(c));
    }),
  });
  methods(sync, "/rotate", { POST: syncRoute(async (c) => rotate(await requireDevice(c), await readBody(c, rotateSchema), ctx(c))) });
  /** Registers (or clears) this device's Expo push token (#32). */
  methods(sync, "/push-token", {
    POST: syncRoute(async (c) => {
      await setPushToken(await requireDevice(c), (await readBody(c, pushTokenSchema)).token, ctx(c));
    }),
  });

  // ---- linking ----

  /** Mode 1: a new device's request (public). */
  methods(sync, "/link", { POST: syncRoute(async (c) => createLinkRequest(await readBody(c, createLinkSchema), ip(c), ctx(c))) });
  /** Mode 2: a linked device's offer. */
  methods(sync, "/link/offer", {
    POST: syncRoute(async (c) => {
      const claims = await requireDevice(c);
      await createOffer(claims, (await readBody(c, createOfferSchema)).linkId, ctx(c));
    }),
  });
  /** The approving device reads the request. */
  methods(sync, "/link/:id", {
    GET: syncRoute(async (c) => linkStatus(await requireDevice(c), param(c, "id", linkIdParam), ctx(c))),
  });
  /** Mode 2: the new device joins an offer (public). */
  methods(sync, "/link/:id/join", {
    POST: syncRoute(async (c) => joinOffer(param(c, "id", linkIdParam), await readBody(c, joinLinkSchema), ip(c), ctx(c))),
  });
  methods(sync, "/link/:id/approve", {
    POST: syncRoute(async (c) => approveLink(await requireDevice(c), param(c, "id", linkIdParam), await readBody(c, approveLinkSchema), ctx(c))),
  });
  /** The new device polls with its poll token (public). */
  methods(sync, "/link/:id/poll", {
    POST: syncRoute(async (c) => pollLink(param(c, "id", linkIdParam), (await readBody(c, pollLinkSchema)).pollToken, ctx(c))),
  });

  // ---- the relay ----

  methods(sync, "/batches", {
    POST: syncRoute(async (c) => postBatch(await requireDevice(c), await readBody(c, postBatchSchema), ctx(c))),
    /** GET /api/sync/batches?since=<cursor>&limit=<n> */
    GET: syncRoute(async (c) => {
      const claims = await requireDevice(c);
      const { since, limit } = readQuery(c, pullQuerySchema);
      return pullBatches(claims, since, limit, ctx(c));
    }),
  });
  methods(sync, "/handoffs/request", {
    POST: syncRoute(async (c) => {
      await requestHandoff(await requireDevice(c), ctx(c));
    }),
  });
  methods(sync, "/handoffs", {
    GET: syncRoute(async (c) => listHandoffs(await requireDevice(c), ctx(c))),
    POST: syncRoute(async (c) => {
      await createHandoff(await requireDevice(c), await readBody(c, createHandoffSchema), ctx(c));
    }),
  });
  methods(sync, "/handoffs/:id", {
    DELETE: syncRoute(async (c) => {
      await deleteHandoff(await requireDevice(c), param(c, "id", uuidParam), ctx(c));
    }),
  });
  methods(sync, "/handoffs/:id/complete", {
    POST: syncRoute(async (c) => {
      await completeHandoff(await requireDevice(c), param(c, "id", uuidParam), ctx(c));
    }),
  });
  methods(sync, "/handoffs/:id/chunks/:n", {
    PUT: syncRoute(async (c) => {
      const claims = await requireDevice(c);
      await putHandoffChunk(claims, param(c, "id", uuidParam), param(c, "n", chunkParam), (await readBody(c, handoffChunkSchema)).data, ctx(c));
    }),
    GET: syncRoute(async (c) => getHandoffChunk(await requireDevice(c), param(c, "id", uuidParam), param(c, "n", chunkParam), ctx(c))),
  });

  return sync;
}
