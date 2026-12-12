// SPDX-License-Identifier: AGPL-3.0-only
// Test-only: runs the app's own drizzle-orm/expo-sqlite driver and bundled
// migrations against Node's built-in SQLite, so data-layer tests exercise
// the same SQL the phone does without a device or a native test dependency.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { drizzle } from "drizzle-orm/expo-sqlite/driver";
import { migrate } from "drizzle-orm/expo-sqlite/migrator";
import type { SQLiteDatabase } from "expo-sqlite";
import * as schema from "../db/schema";
import { freeStatements } from "../db/freeStatements";
import { migrations } from "../db/migrations";
import type { DB } from "./db";

/** The slice of expo-sqlite's SQLiteDatabase that drizzle's driver calls. */
function expoShim(sqlite: DatabaseSync) {
  return {
    prepareSync(source: string) {
      const stmt = sqlite.prepare(source);
      // Like expo-sqlite, runs the statement once, and reading the rows of
      // a write doesn't run it again.
      const execute = (params: SQLInputValue[], arrays: boolean) => {
        if (stmt.columns().length === 0) {
          const { changes, lastInsertRowid } = stmt.run(...params);
          return { changes: Number(changes), lastInsertRowId: Number(lastInsertRowid), getAllSync: () => [] };
        }
        stmt.setReturnArrays(arrays);
        const rows = stmt.all(...params);
        return { changes: 0, lastInsertRowId: 0, getAllSync: () => rows };
      };
      return {
        executeSync: (params: SQLInputValue[] = []) => execute(params, false),
        executeForRawResultSync: (params: SQLInputValue[] = []) => execute(params, true),
        finalizeSync() {},
      };
    },
  };
}

/** A fresh in-memory database with every bundled migration, or only the
 * first `upTo` (finish with migrateTestDb), to test a migration's effect on
 * data written before it. */
export async function createTestDb(upTo?: number): Promise<DB> {
  const sqlite = new DatabaseSync(":memory:");
  const db = drizzle(freeStatements(expoShim(sqlite) as unknown as SQLiteDatabase), { schema });
  if (upTo === undefined) await migrate(db, migrations);
  else await migrate(db, { ...migrations, journal: { ...migrations.journal, entries: migrations.journal.entries.slice(0, upTo) } });
  return db;
}

/** Applies the bundled migrations a createTestDb(upTo) database is missing. */
export async function migrateTestDb(db: DB) {
  await migrate(db, migrations);
}
