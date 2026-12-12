// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from "@playwright/test";

// Amounts with no exchange rate (rate-note, M05g, M05h, M09b): left out and
// named, never valued 1:1 with the US dollar. No rates can be fetched here.
test.use({ serviceWorkers: "block" });

const account = (id: string, currency: string, openingBalance: number) => ({ id, name: `${currency} wallet`, currency, openingBalance, type: "cash" });
const month = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};

async function start(page: Page, width: number, backup: object) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/currency-api/, (route) => route.abort());
  await page.setViewportSize({ width, height: 900 });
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

const visible = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();

for (const [name, width] of [["wide", 1280], ["phone", 390]] as const) {
  test(`${name}: a currency with no rate is left out and named, and setting a rate brings it in`, async ({ page }) => {
    const errors = await start(page, width, {
      accounts: [account("usd", "USD", 100_00), account("ngn", "NGN", 1_000_000_00)],
      categories: [{ id: "food", name: "Test food", kind: "expense", color: "stone", icon: "more" }],
      transactions: [
        { id: "t1", type: "expense", accountId: "usd", categoryId: "food", amount: 30_00, currency: "USD", occurredAt: month() },
        { id: "t2", type: "expense", accountId: "ngn", categoryId: "food", amount: 900_00, currency: "NGN", occurredAt: month() },
      ],
      budgets: [{ id: "b1", categoryId: "food", period: month(), amount: 500_00, currency: "USD" }],
    });
    const note = () => page.getByRole("link", { name: /^Not included: NGN \(no exchange rate\)/ }).filter({ visible: true }).first();

    await page.goto("/app/");
    await expect(visible(page, "$70.00")).toBeVisible();
    await expect(note()).toBeVisible();
    // Its own amount is still there, and the change it could alter isn't.
    await expect(visible(page, "999,100.00")).toBeVisible();
    await expect(page.getByText("this month", { exact: true })).toHaveCount(0);

    await page.goto("/app/accounts");
    await expect(visible(page, "$70.00")).toBeVisible();
    await expect(note()).toBeVisible();
    await expect(page.getByText(/^≈/)).toHaveCount(0);

    await page.goto("/app/budgets");
    await expect(visible(page, "$30+ / $500")).toBeVisible();
    await expect(visible(page, "Can’t tell: no exchange rate")).toBeVisible();
    await expect(page.getByText(/On track/)).toHaveCount(0);

    await page.goto("/app/analytics");
    await expect(note()).toBeVisible();
    await expect(page.getByText(/%$/).filter({ visible: true })).toHaveCount(0);

    await page.goto("/app/activity");
    await expect(visible(page, "−$30.00")).toBeVisible();
    await note().click();
    await expect(page).toHaveURL(/\/app\/rates$/);

    await visible(page, "No rate yet").click();
    const dialog = page.locator("input:visible").last();
    await dialog.fill("0.001");
    await visible(page, "Use this rate").click();
    await page.waitForTimeout(1500);
    await page.goto("/app/");
    await expect(visible(page, "$1,069.10")).toBeVisible();
    await expect(page.getByRole("link", { name: /^Not included/ })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("when nothing can be converted, the total is unavailable rather than zero", async ({ page }) => {
  const errors = await start(page, 390, { accounts: [account("ngn", "NGN", 1_000_000_00)] });
  await page.goto("/app/");
  await expect(visible(page, "Total unavailable")).toBeVisible();
  await page.goto("/app/accounts");
  await expect(visible(page, "Total unavailable")).toBeVisible();
  await page.goto("/app/analytics");
  await expect(visible(page, "Total unavailable")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a budget already past 70% stays near its limit when a rate is missing", async ({ page }) => {
  const errors = await start(page, 390, {
    accounts: [account("usd", "USD", 1_000_00), account("ngn", "NGN", 1_000_000_00)],
    categories: [{ id: "food", name: "Test food", kind: "expense", color: "stone", icon: "more" }],
    transactions: [
      { id: "t1", type: "expense", accountId: "usd", categoryId: "food", amount: 400_00, currency: "USD", occurredAt: month() },
      { id: "t2", type: "expense", accountId: "ngn", categoryId: "food", amount: 900_00, currency: "NGN", occurredAt: month() },
    ],
    budgets: [{ id: "b1", categoryId: "food", period: month(), amount: 500_00, currency: "USD" }],
  });
  await page.goto("/app/budgets");
  await expect(visible(page, "$400+ / $500")).toBeVisible();
  await expect(visible(page, "Near limit · up to $100 left")).toBeVisible();
  await expect(page.getByText(/Can’t tell/).filter({ visible: true })).toHaveCount(0);
  await page.goto("/app/");
  await expect(visible(page, "80%+")).toBeVisible();
  expect(errors).toEqual([]);
});
