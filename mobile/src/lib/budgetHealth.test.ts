// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "../i18n/en";
import { budgetFigure, healthOf, statusLabel, summarize } from "./budgetHealth";

const budget = (pct: number, missing: string[] = [], { currency = "USD", convertedFrom = [] as string[], remaining = 500 - pct * 5 } = {}) => ({
  pct,
  over: pct > 100,
  missing,
  remaining,
  currency,
  convertedFrom,
});

test("budget health with every rate", () => {
  assert.equal(healthOf(budget(50)), "ok");
  assert.equal(healthOf(budget(77)), "near");
  assert.equal(healthOf(budget(120)), "over");
});

test("with a missing rate, only what more spending can't undo is told", () => {
  assert.equal(healthOf(budget(50, ["NGN"])), "unknown");
  // Known spending is the least it can be: past 70% stays past 70%.
  assert.equal(healthOf(budget(77, ["NGN"])), "near");
  assert.equal(healthOf(budget(120, ["NGN"])), "over");
  assert.match(statusLabel(budget(77, ["NGN"]), en), /up to/);
  assert.doesNotMatch(statusLabel(budget(77), en), /up to/);
  assert.equal(summarize([budget(77, ["NGN"]), budget(50, ["NGN"])], en).state, "near");
});

test("a yen budget shows cents only while nothing was converted into it", () => {
  assert.deepEqual(budgetFigure({ convertedFrom: [] }), { exact: true });
  assert.deepEqual(budgetFigure({ convertedFrom: ["USD"] }), { exact: false });
  assert.match(statusLabel(budget(50, [], { currency: "JPY", remaining: 49.45 }), en), /JPY 49\.45/);
  assert.match(statusLabel(budget(50, [], { currency: "JPY", remaining: 50 }), en), /JPY 50(?![.\d])/);
  const converted = statusLabel(budget(50, [], { currency: "JPY", remaining: 49.45, convertedFrom: ["USD"] }), en);
  assert.match(converted, /JPY 49(?![.\d])/);
});
