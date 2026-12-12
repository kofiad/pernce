// SPDX-License-Identifier: AGPL-3.0-only
import type { SQLiteBindParams, SQLiteDatabase } from "expo-sqlite";

/** The part of expo-sqlite's database that drizzle's driver uses. */
type Client = Pick<SQLiteDatabase, "prepareSync">;
type Statement = ReturnType<Client["prepareSync"]>;
type Result = { getAllSync(): unknown[]; changes: number; lastInsertRowId: number };

/** What drizzle's driver should get instead of the database itself. The
 * driver prepares a statement for every query and never finalizes it, so
 * each query leaks a few KB until the database closes, which here is never:
 * on web, a tab left open long enough runs SQLite out of memory (its limit
 * is 2 GB). This prepares the statement when it's run, reads every row, and
 * finalizes it straight away. */
export function freeStatements(database: Client): SQLiteDatabase {
  function execute(source: string, run: (statement: Statement) => Result) {
    const statement = database.prepareSync(source);
    try {
      return read(run(statement));
    } finally {
      try {
        statement.finalizeSync();
      } catch {
        // After a failed query, finalizing reports the same failure again;
        // the statement is freed either way, and the query's own error is
        // the useful one.
      }
    }
  }
  const client = {
    prepareSync: (source: string) => ({
      executeSync: (params: SQLiteBindParams) => execute(source, (s) => s.executeSync(params)),
      executeForRawResultSync: (params: SQLiteBindParams) => execute(source, (s) => s.executeForRawResultSync(params)),
    }),
  };
  return client as unknown as SQLiteDatabase;
}

/** Reads a result to the end. Safe for writes: getAllSync doesn't step the
 * statement again when the first step returned no row. */
function read(result: Result) {
  const { changes, lastInsertRowId } = result;
  const rows = result.getAllSync();
  return { changes, lastInsertRowId, getAllSync: () => rows, getFirstSync: () => rows[0] ?? null };
}
