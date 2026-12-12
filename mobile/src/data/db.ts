// SPDX-License-Identifier: AGPL-3.0-only
import { eq, gt, lt, sql, type SQL } from "drizzle-orm";
import type { BaseSQLiteDatabase, SQLiteColumn } from "drizzle-orm/sqlite-core";
import type * as schema from "../db/schema";

/** What every data-layer function takes. Both the app's expo-sqlite
 * database and the Node tests' database (test-utils.ts) are this type, and
 * so is the `tx` inside db.transaction(), so functions compose inside a
 * transaction. The data layer never imports React Native or Expo, so it
 * runs unchanged under `pnpm test`. */
export type DB = BaseSQLiteDatabase<"sync", any, typeof schema>;

/** Counts every row this connection has changed, inside a transaction too.
 * Something read while it's the same can't be stale. Undefined if it can't
 * be read. Drivers return a raw row as an object or as an array of values. */
export function totalChanges(db: DB): number | undefined {
  const row = db.get<{ n: number } | [number]>(sql`select total_changes() as n`);
  return Array.isArray(row) ? row[0] : row?.n;
}

/** Groups per call for grouped reads that grow with the history. */
export const PAGE_GROUPS = 1000;

/** Like allPages, for grouped queries, which have no id to continue from.
 * `page` must order by everything it groups by. Synchronous, so nothing
 * can change between pages. Each page makes SQLite build and skip every
 * group before it, so it's for small tables: reads that grow with the
 * history go through allByDay. */
export function allGroups<T>(page: (limit: number, offset: number) => T[]): T[] {
  const out: T[] = [];
  for (;;) {
    const rows = page(PAGE_GROUPS, out.length);
    for (const r of rows) out.push(r);
    if (rows.length < PAGE_GROUPS) return out;
  }
}

/** Which days allByDay asks for: those after `after` in the read's order
 * (all of them when null), or the one day `on`. */
export type DayRange = { after: string | null } | { on: string };

/** The condition for `range` on a "YYYY-MM-DD" column read in `order`. */
export function inDayRange(column: SQLiteColumn, range: DayRange, order: "asc" | "desc" = "asc"): SQL | undefined {
  if ("on" in range) return eq(column, range.on);
  if (range.after === null) return undefined;
  return order === "asc" ? gt(column, range.after) : lt(column, range.after);
}

/** Every group of a grouped read whose groups each belong to one day, a
 * page at a time like allGroups, but each page carries on from the last day
 * seen rather than from an offset. `read` takes the days to read (its
 * condition from inDayRange) and at most how many groups, and must order by
 * the day first, then the rest of what it groups by.
 *
 * A full page may end partway through a day, so that day is left out of
 * it and read whole by itself, which is never more than one day's groups. */
export function allByDay<T extends { date: string }>(read: (range: DayRange, limit?: number) => T[]): T[] {
  const out: T[] = [];
  let after: string | null = null;
  for (;;) {
    const rows = read({ after }, PAGE_GROUPS);
    if (rows.length < PAGE_GROUPS) {
      for (const r of rows) out.push(r);
      return out;
    }
    const last = rows[rows.length - 1].date;
    for (const r of rows) if (r.date !== last) out.push(r);
    for (const r of read({ on: last })) out.push(r);
    after = last;
  }
}

/** Rows per call for reads that can return a whole table. */
export const PAGE_ROWS = 200;

/** Reads every row a query matches, PAGE_ROWS at a time in id order. On
 * web, one synchronous expo-sqlite call can return only about 1 MB (a few
 * thousand transactions), so a read that grows with the user's history
 * goes through this. `page` returns the next rows after `afterId` (all
 * from the start when null), ordered by id, at most `limit` of them. Still
 * synchronous: nothing can write between pages. */
export function allPages<T extends { id: string }>(page: (afterId: string | null, limit: number) => T[]): T[] {
  const out: T[] = [];
  let afterId: string | null = null;
  for (;;) {
    const rows = page(afterId, PAGE_ROWS);
    out.push(...rows);
    if (rows.length < PAGE_ROWS) return out;
    afterId = rows[rows.length - 1].id;
  }
}
