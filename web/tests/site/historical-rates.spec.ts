// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page, type Route } from "@playwright/test";

// Past amounts use the market rate from then (M05i, M10c). The feed here has
// GHS at $0.10 until the end of last month, and $0.05 since.
test.use({ serviceWorkers: "block" });

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Mid-month, so that "this month" has a past. */
const NOW = new Date(2026, 10, 18, 12);
const LAST_MONTH_END = "2026-10-31";

function feed(requested: string[], { dated = true } = {}) {
  return (route: Route) => {
    const date = /\d{4}-\d{2}-\d{2}/.exec(route.request().url())?.[0];
    if (date) requested.push(date);
    if (date && !dated) return route.abort();
    const ghs = date && date <= LAST_MONTH_END ? 10 : 20;
    return route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ date: date ?? iso(NOW), usd: { ghs, eur: 0.5 } }),
    });
  };
}

async function start(page: Page, width: number, handler: (route: Route) => unknown, transactions: object[] = []) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.setFixedTime(NOW);
  await page.route(/currency-api/, handler);
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/app/");
  await page.locator("input").first().fill("Ama");
  await page.getByText("Get started").click();
  await expect(page.getByText("Total net worth").first()).toBeVisible();
  await page.waitForTimeout(1500);
  await page.goto("/app/data");
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Import data (JSON)").filter({ visible: true }).click();
  const account = { id: "momo", name: "MoMo", type: "mobile_money", currency: "GHS", openingBalance: 10_000_00 };
  await (await chooser).setFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "pernce-mobile-backup", version: 2, accounts: [account], transactions })),
  });
  await expect(page.getByText("Imported Pernce export")).toBeVisible();
  return errors;
}

const visible = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
const spent = (id: string, occurredAt: string) => ({ id, type: "expense", accountId: "momo", amount: 100_00, currency: "GHS", occurredAt });

for (const [name, width] of [["wide", 1280], ["phone", 390]] as const) {
  test(`${name}: a balance whose rate halved shows the loss, and the rates are kept`, async ({ page }) => {
    const requested: string[] = [];
    const errors = await start(page, width, feed(requested));
    // Every date there is, whatever the data: 2024-03-02 to now.
    await expect.poll(() => requested.length, { timeout: 30_000 }).toBeGreaterThan(165);
    await page.waitForTimeout(4000);
    expect(requested.at(-1)).toBe("2024-03-02");
    expect(new Set(requested).size).toBe(requested.length);

    const before = requested.length;
    await page.goto("/app/");
    await expect(visible(page, "$500.00")).toBeVisible();
    await expect(visible(page, "−$500.00 (50.0%)")).toBeVisible();
    await expect(visible(page, "this month")).toBeVisible();
    await expect(page.getByText(/estimated/)).toHaveCount(0);

    await page.goto("/app/analytics");
    await page.getByText("Last 3 months", { exact: true }).filter({ visible: true }).click();
    await expect(visible(page, "−50.0%")).toBeAttached();
    await expect(visible(page, "Past values use weekly market rates.")).toBeAttached();
    expect(requested.length, "nothing is downloaded twice").toBe(before);
    expect(errors).toEqual([]);
  });
}

test("each transaction uses the rate from its own date, and the total matches", async ({ page }) => {
  const requested: string[] = [];
  const errors = await start(page, 1280, feed(requested), [spent("old", "2026-10-20"), spent("new", "2026-11-10")]);
  await expect.poll(() => requested.length, { timeout: 30_000 }).toBeGreaterThan(165);
  await page.waitForTimeout(4000);
  await page.goto("/app/activity");
  await page.getByText("This month", { exact: true }).filter({ visible: true }).first().click();
  await page.getByText("All time", { exact: true }).filter({ visible: true }).first().click();
  await expect(visible(page, "≈ $10.00")).toBeVisible();
  await expect(visible(page, "≈ $5.00")).toBeVisible();
  await expect(visible(page, "$15.00")).toBeVisible();

  // A date being typed, or one that can't be, doesn't break the form.
  await visible(page, "≈ $10.00").click();
  await expect(visible(page, "≈ $10.00 USD at the rate then")).toBeVisible();
  await page.getByText("Oct 20").filter({ visible: true }).last().click();
  const date = page.getByPlaceholder("YYYY-MM-DD");
  for (const text of ["2026-1", "", "9999-99-99", "2026-11-18"]) await date.fill(text);
  await expect(page.getByText("≈ $5.00 USD at today’s rate")).toBeAttached();
  expect(errors).toEqual([]);
});

test("without past rates, estimates are marked, and offline stops asking", async ({ page }) => {
  const requested: string[] = [];
  const errors = await start(page, 390, feed(requested, { dated: false }), [spent("old", "2026-10-20")]);
  await page.waitForTimeout(4000);
  await page.goto("/app/");
  await expect(visible(page, "this month · estimated")).toBeVisible();
  await expect(visible(page, "$495.00")).toBeVisible();
  await page.goto("/app/analytics");
  await page.getByText("Last 3 months", { exact: true }).filter({ visible: true }).click();
  await expect(visible(page, "Some past amounts use estimated rates.")).toBeVisible();
  // Three dates on two hosts each time the app opens or a currency is added.
  expect(requested.length).toBeLessThanOrEqual(6 * 4);
  expect(errors).toEqual([]);
});
