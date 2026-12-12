// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";

// The update that gives currencies their ISO decimals without rounding
// anything (mobile migration 0005), on the web: the saved database of the
// version before, opened by this build. 3-decimal currencies gain a digit;
// yen keep their cents but are shown and typed in whole units. The
// migration's own rules are tested in mobile/src/db/isoDecimals.test.ts.
test.use({ serviceWorkers: "block" });

type Rows = {
  accounts: { id: string; currency: string; opening: number }[];
  expenses?: { id: string; account: string; currency: string; amount: number; note: string; deleted?: 1 }[];
};

/** A database file as that version saved it. Amounts are in hundredths. */
function oldDatabase(rows: Rows): number[] {
  const dir = mkdtempSync(join(tmpdir(), "pernce-"));
  try {
    const file = join(dir, "old.db");
    const script = join(import.meta.dirname, "fixtures", "old-database.mjs");
    execFileSync("node", ["--no-warnings=ExperimentalWarning", "--experimental-sqlite", script, file, JSON.stringify(rows)]);
    return [...readFileSync(file)];
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** Saves `bytes` where the app keeps its database. */
async function save(page: Page, bytes: number[]) {
  await page.goto("/privacy");
  await page.evaluate(async (data) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("pernce", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("snapshots");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("snapshots", "readwrite");
      tx.objectStore("snapshots").put(new Uint8Array(data), "pernce.db");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, bytes);
}

const saved = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open("pernce");
      req.onsuccess = () => resolve(req.result);
    });
    const bytes = await new Promise<Uint8Array>((resolve) => {
      const req = db.transaction("snapshots").objectStore("snapshots").get("pernce.db");
      req.onsuccess = () => resolve(req.result);
    });
    db.close();
    return [...bytes];
  });

const visible = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();

/** Today's rates: 1 USD = 150 JPY = 0.3 KWD. Past (dated) ones never load. */
const fx = (route: Route) =>
  /\d{4}-\d{2}-\d{2}/.test(route.request().url())
    ? route.abort()
    : route.fulfill({ contentType: "application/json", body: JSON.stringify({ date: new Date().toISOString().slice(0, 10), usd: { jpy: 150, kwd: 0.3 } }) });

/** The base currency is JPY (fixtures/old-database.mjs). */
const OLD = {
  accounts: [
    { id: "jpy", currency: "JPY", opening: 1500_75 },
    { id: "kwd", currency: "KWD", opening: 1_23 },
  ],
  expenses: [
    { id: "ramen", account: "jpy", currency: "JPY", amount: 980_55, note: "Ramen" },
    { id: "taxi", account: "jpy", currency: "JPY", amount: 2000_00, note: "Taxi" },
    { id: "gone", account: "jpy", currency: "JPY", amount: 5_55, note: "Deleted before", deleted: 1 as const },
  ],
};

for (const [name, width] of [["wide", 1280], ["phone", 390]] as const) {
  test(`${name}: nothing is rounded; yen show cents only when they have some, converted totals in whole yen`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(/currency-api/, fx);
    await page.setViewportSize({ width, height: 900 });
    await save(page, oldDatabase(OLD));

    await page.goto("/app/");
    await expect(visible(page, "Total net worth")).toBeVisible();
    await expect(page.getByText(/rounded/i)).toHaveCount(0);
    // 1500.75 - 980.55 - 2000 = -1479.80, to the cent.
    await expect(visible(page, "−JPY 1,479.80")).toBeVisible();
    await expect(visible(page, "KWD 1.230")).toBeVisible();
    // KWD 1.230 is $4.10, so ¥615: the total is ¥-864.80, shown in whole yen.
    await expect(visible(page, /^−JPY 865$/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`home-${name}.png`), fullPage: true });

    // The expenses are from September: the account lists them all.
    await page.goto("/app/accounts/jpy");
    await expect(visible(page, "−JPY 980.55")).toBeVisible();
    await expect(visible(page, /^−JPY 2,000$/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`account-${name}.png`), fullPage: true });
    await page.waitForTimeout(1500);

    // The amounts aren't converted again after a reload.
    await page.goto("/app/accounts");
    await expect(visible(page, "−JPY 1,479.80")).toBeVisible();
    await expect(visible(page, "KWD 1.230")).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("amounts are typed with the currency's decimals, a point in yen is an error, and an old amount is kept while untouched", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/currency-api/, fx);
  await page.setViewportSize({ width: 390, height: 900 });
  await save(page, oldDatabase(OLD));
  await page.goto("/app/");
  await expect(visible(page, "−JPY 1,479.80")).toBeVisible();

  // A new yen amount: whole yen only.
  await page.goto("/app/transaction?type=expense&accountId=jpy");
  const amount = page.getByLabel("Amount").filter({ visible: true }).first();
  await expect(amount).toHaveAttribute("placeholder", "0");
  await amount.pressSequentially("100.55");
  await expect(amount).toHaveValue("100.55");
  const save_ = page.getByRole("button", { name: /^(Add|Save) / }).last();
  await save_.click();
  await expect(visible(page, "JPY has no decimal places")).toBeVisible();
  await amount.fill("100");
  await save_.click();
  await expect(visible(page, "−JPY 1,579.80")).toBeVisible();
  await page.waitForTimeout(1500);

  // Editing the old ramen: its 980.55 stays while the amount isn't touched.
  await page.goto("/app/transaction?id=ramen");
  const edit = page.getByLabel("Amount").filter({ visible: true }).first();
  await expect(edit).toHaveValue("980.55");
  await page.getByRole("textbox", { name: "Note (optional)" }).filter({ visible: true }).first().fill("Ramen, edited");
  await page.getByRole("button", { name: /^Save/ }).last().click();
  await expect(visible(page, "−JPY 1,579.80")).toBeVisible();
  await page.waitForTimeout(1500);
  await page.goto("/app/transaction?id=ramen");
  await expect(edit).toHaveValue("980.55");
  await edit.fill("980.5");
  await page.getByRole("button", { name: /^Save/ }).last().click();
  await expect(visible(page, "JPY has no decimal places")).toBeVisible();

  // Dinars take three decimals.
  await page.goto("/app/transaction?type=expense&accountId=kwd");
  await page.getByLabel("Amount").filter({ visible: true }).first().pressSequentially("1.234");
  await page.getByRole("button", { name: /^(Add|Save) / }).last().click();
  await expect(visible(page, "Balance −KWD 0.004")).toBeVisible();
  await page.waitForTimeout(1500);
  await page.goto("/app/accounts");
  await expect(visible(page, "−KWD 0.004")).toBeVisible();
  await expect(visible(page, "−JPY 1,579.80")).toBeVisible();
  expect(errors).toEqual([]);
});

test("editing a received amount worked out from a rate drops the cents nobody typed", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/currency-api/, fx);
  await page.setViewportSize({ width: 390, height: 900 });
  await save(page, oldDatabase(OLD));
  await page.goto("/app/");
  await expect(visible(page, "−JPY 1,479.80")).toBeVisible();

  await page.goto("/app/transaction?type=transfer&accountId=kwd");
  await page.getByRole("button", { name: "To account" }).filter({ visible: true }).first().click();
  await visible(page, "JPY wallet").click();
  const sent = page.getByLabel("Amount sent").filter({ visible: true }).first();
  await expect(page.getByRole("button", { name: "To account" }).filter({ visible: true }).first()).toContainText("JPY wallet");
  await page.waitForTimeout(500); // the account sheet closing
  await sent.fill("1.234");
  await expect(sent).toHaveValue("1.234");
  await page.getByText("Edit", { exact: true }).filter({ visible: true }).first().click();
  await page.getByRole("textbox", { name: "Exchange rate" }).filter({ visible: true }).first().fill("123.45");
  // 1.234 x 123.45 = 152.3373: worked out, so it keeps its cents.
  const received = page.getByLabel("Amount received").filter({ visible: true }).first();
  await expect(received).toHaveValue("152.34");
  // The rate's "1 KWD =" and "JPY" stay on one line each, even on a phone.
  for (const label of [/^1 KWD =$/, /^JPY$/]) {
    const box = await page.getByText(label).filter({ visible: true }).first().boundingBox();
    expect(box!.height, String(label)).toBeLessThan(30);
  }
  await page.screenshot({ path: test.info().outputPath("transfer-rate.png"), fullPage: true });

  // Typed over, it's a typed amount: whole yen, not refused for ".34".
  await received.fill("1152.34");
  await expect(received).toHaveValue("1152");
  await page.screenshot({ path: test.info().outputPath("transfer-edited.png"), fullPage: true });
  await page.getByRole("button", { name: /^(Add|Save) / }).last().click();
  await expect(page.getByText("JPY has no decimal places")).toHaveCount(0);
  await page.waitForTimeout(1500);
  await page.goto("/app/accounts");
  // -1479.80 + 1152, and 1.230 - 1.234 dinars.
  await expect(visible(page, "−JPY 327.80")).toBeVisible();
  await expect(visible(page, "−KWD 0.004")).toBeVisible();
  expect(errors).toEqual([]);
});

test("an amount too large to convert stops the update, and the saved data isn't touched", async ({ page }) => {
  const before = oldDatabase({
    accounts: [
      { id: "jpy", currency: "JPY", opening: 1500_75 },
      { id: "kwd", currency: "KWD", opening: 900719925474100 },
    ],
  });
  await save(page, before);
  await page.goto("/app/");
  await expect(page.getByText(/Couldn.t open the local database/)).toBeVisible();
  await page.waitForTimeout(3000);
  expect(await saved(page)).toEqual(before);
});
