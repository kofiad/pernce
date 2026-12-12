// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page, type Route } from "@playwright/test";

// Home's "Rates today" (M05j): today's market rates are downloaded per device
// and refreshed on coming back to the app; the change line says which day
// they're from, but only when market rates can move the total.
test.use({ serviceWorkers: "block" });

const account = (id: string, currency: string, openingBalance: number) => ({ id, name: `${currency} wallet`, currency, openingBalance, type: "cash" });
const today = () => new Date().toISOString().slice(0, 10);

/** Today's rates, unless `offline.value`; past (dated) rates never load. */
function fx(offline: { value: boolean }, calls: string[]) {
  return (route: Route) => {
    const url = route.request().url();
    if (/\d{4}-\d{2}-\d{2}/.test(url)) return route.abort();
    calls.push(url);
    if (offline.value) return route.abort();
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ date: today(), usd: { eur: 0.5, ghs: 12 } }) });
  };
}

async function start(page: Page, backup: object, offline = { value: false }, calls: string[] = []) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/currency-api/, fx(offline, calls));
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/app/");
  await page.locator("input").first().fill("Ama");
  await page.getByText("Get started").click();
  await expect(page.getByText("Total net worth").first()).toBeVisible();
  await page.waitForTimeout(1500);
  await page.goto("/app/data");
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Import data (JSON)").filter({ visible: true }).click();
  await (await chooser).setFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "pernce-mobile-backup", version: 2, ...backup })),
  });
  await expect(page.getByText("Imported Pernce export")).toBeVisible();
  await page.waitForTimeout(1500);
  return errors;
}

const ratesLink = (page: Page) => page.getByRole("link", { name: /^Rates (today|yesterday|\w+ \d+)/ }).filter({ visible: true });

test("a foreign holding shows the rates day, which opens Exchange rates", async ({ page }) => {
  const errors = await start(page, { accounts: [account("usd", "USD", 100_00), account("eur", "EUR", 100_00)] });
  await page.goto("/app/");
  await expect(page.getByText("Rates today").filter({ visible: true })).toBeVisible();
  await ratesLink(page).click();
  await expect(page).toHaveURL(/\/app\/rates$/);
  expect(errors).toEqual([]);
});

test("hidden when everything is in the base currency", async ({ page }) => {
  const errors = await start(page, { accounts: [account("usd", "USD", 100_00)] });
  await page.goto("/app/");
  await expect(page.getByText(/^this month/).filter({ visible: true })).toBeVisible();
  await expect(ratesLink(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("hidden when every currency involved has a manual rate", async ({ page }) => {
  const errors = await start(page, {
    accounts: [account("usd", "USD", 100_00), account("eur", "EUR", 100_00)],
    rateOverrides: [{ currency: "EUR", rateToUsd: "1.1" }],
  });
  await page.goto("/app/");
  await expect(page.getByText(/^this month/).filter({ visible: true })).toBeVisible();
  await expect(ratesLink(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("coming back online downloads again at once after a failed try", async ({ page }) => {
  const offline = { value: true };
  const calls: string[] = [];
  const errors = await start(page, { accounts: [account("usd", "USD", 100_00), account("eur", "EUR", 100_00)] }, offline, calls);
  await page.goto("/app/");
  await expect(page.getByText("Total net worth").first()).toBeVisible();
  await page.waitForTimeout(1500);
  // Never downloaded: no rates day, and focusing again within 15 minutes
  // doesn't try again.
  await expect(ratesLink(page)).toHaveCount(0);
  const before = calls.length;
  expect(before).toBeGreaterThan(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(500);
  expect(calls.length).toBe(before);

  offline.value = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("Rates today").filter({ visible: true })).toBeVisible();
  expect(calls.length).toBeGreaterThan(before);
  expect(errors).toEqual([]);
});
