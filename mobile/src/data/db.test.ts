// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_GROUPS, allByDay, type DayRange } from "./db";

/** A grouped read over `groups` (sorted by day), as SQLite would answer it. */
function reader(groups: { date: string; n: number }[]) {
  const calls: DayRange[] = [];
  const read = (range: DayRange, limit?: number) => {
    calls.push(range);
    const rows = groups.filter((g) => ("on" in range ? g.date === range.on : range.after === null || g.date > range.after));
    return limit === undefined ? rows : rows.slice(0, limit);
  };
  return { read, calls };
}

const day = (i: number) => `2026-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`;

test("allByDay reads every group once, across pages that end partway through a day", () => {
  // 3 groups a day: PAGE_GROUPS isn't a multiple of 3, so pages split days.
  const groups = Array.from({ length: PAGE_GROUPS * 2 + 7 }, (_, i) => ({ date: day(Math.floor(i / 3)), n: i }));
  const { read, calls } = reader(groups);
  assert.deepEqual(allByDay(read), groups);
  // One read per page, plus one for each day a page split.
  assert.equal(calls.length, 5);
});

test("allByDay gets through a day with more groups than a page", () => {
  const groups = [
    { date: "2026-01-01", n: 0 },
    ...Array.from({ length: PAGE_GROUPS + 5 }, (_, i) => ({ date: "2026-01-02", n: i + 1 })),
    { date: "2026-01-03", n: -1 },
  ];
  const { read } = reader(groups);
  assert.deepEqual(allByDay(read), groups);
});

test("allByDay with less than a page reads once", () => {
  const groups = [{ date: "2026-01-01", n: 1 }];
  const { read, calls } = reader(groups);
  assert.deepEqual(allByDay(read), groups);
  assert.equal(calls.length, 1);
});
