// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CATEGORIES } from "./categories";
import { colors, contrastRatio, initialsBackground, isColorValue, resolveColor } from "./tokens";
import { ACCOUNT_COLORS } from "./currency";

test("tokens: every category and account color resolves", () => {
  for (const c of DEFAULT_CATEGORIES) assert.ok(c.color in colors, c.color);
  for (const c of ACCOUNT_COLORS) assert.ok(c in colors, c);
});

test("tokens: stored colors are a token or a lowercase #rrggbb", () => {
  assert.ok(isColorValue("accent-teal"));
  assert.ok(isColorValue("#2f8f6b"));
  for (const bad of ["#2F8F6B", "#fff", "2f8f6b", "red", "", null, 1]) assert.equal(isColorValue(bad), false, String(bad));
  assert.equal(resolveColor("#2f8f6b"), "#2f8f6b");
  assert.equal(resolveColor("accent-teal"), colors["accent-teal"]);
  assert.equal(resolveColor("nope"), colors.stone);
});

test("initials backgrounds reach 4.5:1 with white, and only change when they must", () => {
  for (const name of Object.keys(colors)) {
    if (!name.startsWith("accent-") && name !== "primary") continue;
    const bg = initialsBackground(name);
    assert.ok(contrastRatio("#ffffff", bg) >= 4.5, `${name} -> ${bg}`);
    if (contrastRatio("#ffffff", resolveColor(name)) >= 4.5) assert.equal(bg, resolveColor(name), name);
  }
  assert.equal(initialsBackground("#0b7a62"), "#0b7a62");
  assert.notEqual(initialsBackground("#a68700"), "#a68700");
  assert.ok(contrastRatio("#ffffff", initialsBackground("#ffff00")) >= 4.5);
  assert.equal(initialsBackground("#A68700"), initialsBackground("#a68700"));
  for (const other of ["rgb(255, 255, 0)", "#ff0", "nope", "constructor"]) assert.equal(initialsBackground(other), other);
});
