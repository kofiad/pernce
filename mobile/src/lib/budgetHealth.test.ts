import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "../i18n/en";
import { healthOf, statusLabel, summarize } from "./budgetHealth";

const budget = (pct: number, missing: string[] = []) => ({
  pct,
  over: pct > 100,
  missing,
  remaining: 500 - pct * 5,
  currency: "USD",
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
