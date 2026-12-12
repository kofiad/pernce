// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SQLiteDatabase } from "expo-sqlite";
import { freeStatements } from "./freeStatements";

/** A database that counts statements; `fail` makes them throw when run. */
function counted({ fail = false } = {}) {
  const log: string[] = [];
  const run = () => {
    log.push("run");
    if (fail) throw new Error("constraint failed");
    return {
      changes: 1,
      lastInsertRowId: 7,
      getAllSync: () => {
        log.push("read");
        return [["a"], ["b"]];
      },
    };
  };
  const database = {
    prepareSync: () => {
      log.push("prepare");
      return {
        executeSync: run,
        executeForRawResultSync: run,
        finalizeSync: () => {
          log.push("finalize");
          if (fail) throw new Error("Error finalizing statement");
        },
      };
    },
  };
  return { log, client: freeStatements(database as unknown as SQLiteDatabase) };
}

test("each run prepares, runs once, reads and finalizes; results stay readable", () => {
  const { log, client } = counted();
  const statement = client.prepareSync("select 1");
  assert.deepEqual(log, [], "preparing is left until it runs, so an unused query can't leak");
  const result = statement.executeSync([]);
  assert.deepEqual(log, ["prepare", "run", "read", "finalize"]);
  assert.deepEqual([result.changes, result.lastInsertRowId], [1, 7]);
  assert.deepEqual(result.getAllSync(), [["a"], ["b"]]);
  assert.deepEqual(result.getFirstSync(), ["a"]);
  assert.equal(log.length, 4);
  statement.executeForRawResultSync([]);
  assert.deepEqual(log.slice(4), ["prepare", "run", "read", "finalize"], "a query can run again");
});

test("a failed query is finalized too, and its own error is the one thrown", () => {
  const { log, client } = counted({ fail: true });
  assert.throws(() => client.prepareSync("insert").executeSync([]), /constraint failed/);
  assert.deepEqual(log, ["prepare", "run", "finalize"]);
});
