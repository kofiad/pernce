import { inArray, type SQL } from "drizzle-orm";
import type { DbClient } from "../db/batch";
import { syncSessions, syncSupersededTokens } from "../db/schema";

/** The statements that delete the sessions matching `where` and the
 * superseded tokens kept for them, for one runBatch(). Every session is
 * deleted through this: there is no ON DELETE CASCADE (src/db/schema.ts). */
export function deleteSessions(db: DbClient, where: SQL | undefined) {
  const ids = db.select({ id: syncSessions.id }).from(syncSessions).where(where);
  return [
    db.delete(syncSupersededTokens).where(inArray(syncSupersededTokens.sessionId, ids)),
    db.delete(syncSessions).where(where).returning({ id: syncSessions.id }),
  ] as const;
}
