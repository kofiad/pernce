// SPDX-License-Identifier: AGPL-3.0-only
import { refreshAllRates } from "./lib/fx";
import { pruneSyncData } from "./sync/relay";
import type { SyncContext } from "./sync/context";

/** The two scheduled jobs. Cloudflare Cron Triggers call
 * scheduled() in src/worker.ts; src/routes/cron.ts runs them by hand over
 * HTTP. Keep the schedules in step with wrangler.jsonc. */
export const FX_RATES_CRON = "0 6 * * *";
export const SYNC_PRUNE_CRON = "30 6 * * *";

export const refreshRates = (ctx: SyncContext) => refreshAllRates({ db: ctx.db });
export const pruneSync = (ctx: SyncContext) => pruneSyncData(ctx);
