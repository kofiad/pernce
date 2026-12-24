// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_CATEGORIES, parseAmountInput } from "@pernce/core";
import { createCategory, listCategories } from "../data/categories";
import { changeVersion } from "../data/changes";
import { getAppearance, languageFor, setAppearance } from "../data/preferences";
import { setupProfile } from "../data/profile";
import { createTestDb } from "../data/test-utils";
import { MESSAGES, currencyName, currencyRows, dateLabel, dayHeading, monthYear, ratesDay, translateError, updatedAt } from ".";

const { en, fr } = MESSAGES;
const NB = " ";

test("appearance is a device pref; the language is the phone's", async () => {
  const db = await createTestDb();
  assert.equal(getAppearance(db), "system");
  const v = changeVersion();
  setAppearance(db, "dark");
  assert.equal(getAppearance(db), "dark");
  assert.ok(changeVersion() > v, "a change re-renders the app");
  setAppearance(db, "system");
  assert.equal(getAppearance(db), "system");

  // English for any language the app doesn't speak.
  assert.equal(languageFor("fr-CA"), "fr");
  assert.equal(languageFor("FR"), "fr");
  assert.equal(languageFor("en-US"), "en");
  assert.equal(languageFor("de-DE"), "en");
});

test("first run seeds the default categories in the app's language", async () => {
  const db = await createTestDb();
  setupProfile(db, { name: "Awa", baseCurrency: "XOF" }, fr.defaultCategories);
  const names = listCategories(db).map((c) => c.name);
  assert.ok(names.includes("Courses") && names.includes("Salaire"));
  assert.ok(!names.includes("Groceries"));
  // Every default has a French name.
  for (const c of DEFAULT_CATEGORIES) assert.ok(fr.defaultCategories[c.name], `no French name for "${c.name}"`);
});

test("errors from core and the data layer are translated, values kept", async () => {
  assert.equal(translateError(parseAmountInput("", "USD").error, fr), "Saisissez un montant");
  assert.equal(translateError(parseAmountInput("1.505", "XOF").error, fr), "XOF accepte au plus 2 décimales");
  assert.equal(translateError(parseAmountInput("1.555", "USD").error, fr), "USD accepte au plus 2 décimales");

  const db = await createTestDb();
  setupProfile(db, { baseCurrency: "USD" });
  const clash = () => createCategory(db, { name: "Groceries", kind: "expense", color: "accent-teal", icon: "bag", spendingType: null });
  assert.throws(clash, (e: unknown) => translateError(e, fr) === `Une catégorie de dépenses «${NB}Groceries${NB}» existe déjà`);

  // English and unknown messages pass through.
  assert.equal(translateError(new Error("Enter an amount"), en), "Enter an amount");
  assert.equal(translateError(new Error("Something new"), fr), "Something new");
});

test("every error and unlock prompt sync can show has a French text", () => {
  const read = (name: string) => readFileSync(new URL(`../sync/v2/${name}.ts`, import.meta.url), "utf8");
  const source = ["account", "engine", "trust", "api"].map(read).join("\n");
  const found = [
    ...source.matchAll(/(?:new Error|super|new SyncV2Error)\((?:\d+, "\w+", )?"([^"]+)"\)/g),
    ...source.matchAll(/(?:requireSeed\(ctx, secrets, |reason: |reason \?\? )"([A-Z][^"]+)"/g),
    ...source.matchAll(/super\(.*\? ("[^"]+") : ("[^"]+")\)/g),
  ].flatMap((m) => m.slice(1).map((text) => text.replace(/^"|"$/g, "")));
  assert.ok(found.length > 30, `found only ${found.length}`);
  // The ones with a value in them, and the server's own.
  const others = [
    'Link "Pixel"',
    "Offline. Changes will sync when you're back online.",
    "1 change is too large to sync (very long notes?).",
    "3 changes are too large to sync (very long notes?).",
    "This device's data is too large to send to Pixel. Your changes still sync.",
    "The synced data on this device differs from Pixel. Fetching a fresh copy from another device.",
    "The synced data on Pixel differs from this device. It's fetching a fresh copy.",
    "This account already has 8 devices. Log one out in Linked devices first.",
    "The sync server answered 500.",
    "Your sync storage is full. Wait for older changes to expire.",
    "This server isn't taking new sign-ups right now.",
    "Another device is syncing right now. Try again in a moment.",
  ];
  for (const message of [...found, ...others]) assert.notEqual(translateError(message, fr), message, message);
});

test("dates follow the language", () => {
  const now = new Date(2026, 8, 14, 12);
  assert.equal(dateLabel("2026-09-14", en, now), "Today, Sep 14");
  assert.equal(dateLabel("2026-09-13", fr, now), "Hier, 13 sept.");
  for (const typed of ["", "2026-1", "2026-13-45", "9999-99-99", "2026-02-31"]) assert.equal(dateLabel(typed, en, now), typed);
  assert.equal(dayHeading("2025-12-31", fr, now), "31 déc. 2025");
  assert.equal(monthYear(new Date(2026, 8, 1), fr), "Septembre 2026");
  assert.equal(monthYear(new Date(2026, 8, 1), en), "September 2026");
  assert.equal(updatedAt(new Date(2026, 8, 14, 6, 0).toISOString(), fr, now), "Mis à jour aujourd’hui à 06:00");
  assert.equal(updatedAt(new Date(2026, 8, 12, 6, 0).toISOString(), en, now), "Updated Sep 12 at 06:00");
});

test("currency names are translated, with core's name as the fallback", () => {
  assert.equal(currencyName("USD", fr), "Dollar américain");
  assert.equal(currencyName("ZZZ", fr), "ZZZ");
  // Not in the catalogue: the platform's name in the catalogue's language.
  assert.match(currencyName("ZAR", fr), /rand/i);
  assert.match(currencyName("ZAR", MESSAGES.en), /rand/i);
});

test("currency picker rows: featured first, then A-Z; search matches code or name", () => {
  const rows = currencyRows("", MESSAGES.en);
  assert.deepEqual(rows.slice(0, 9).map((r) => r.code), ["USD", "GHS", "XOF", "XAF", "CAD", "EUR", "GBP", "NGN", "ZAR"]);
  const rest = rows.slice(9).map((r) => r.name);
  assert.deepEqual(rest, [...rest].sort((a, b) => a.localeCompare(b, "en-US")));
  assert.deepEqual(currencyRows("zar", MESSAGES.en).map((r) => r.code), ["ZAR"]);
  assert.ok(currencyRows("rand", MESSAGES.en).some((r) => r.code === "ZAR"));
  assert.deepEqual(currencyRows("zzzz", MESSAGES.en), []);
});

test("ratesDay: today, yesterday, then the date", () => {
  const now = new Date(2026, 10, 18, 12);
  assert.equal(ratesDay(new Date(2026, 10, 18, 6).toISOString(), en, now), "Rates today");
  assert.equal(ratesDay(new Date(2026, 10, 17, 23).toISOString(), en, now), "Rates yesterday");
  assert.equal(ratesDay(new Date(2026, 10, 12, 9).toISOString(), en, now), "Rates Nov 12");
  assert.equal(ratesDay(new Date(2026, 10, 18, 6).toISOString(), fr, now), "Taux du jour");
  assert.equal(ratesDay(new Date(2026, 10, 12, 9).toISOString(), fr, now), "Taux du 12 nov.");
});
