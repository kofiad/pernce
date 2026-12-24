// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from "@playwright/test";

// The notification bell and its panel in the store build. Saves are made to
// fail as a full disk does: the write succeeds and the commit doesn't.

const WARNING = "Changes aren’t being saved";
type TestWindow = Window & { failSaves?: boolean };

async function start(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      const request = put.apply(this, args);
      if ((window as TestWindow).failSaves) request.addEventListener("success", () => this.transaction.abort());
      return request;
    };
  });
  await page.goto("/app/");
  await page.locator("input").first().fill("Persona");
  await page.getByText("Get started").click();
  await expect(page.getByText("Total net worth").first()).toBeVisible();
  await page.waitForTimeout(1500);
}

const failSaves = (page: Page, fail: boolean) =>
  page.evaluate((f) => {
    (window as TestWindow).failSaves = f;
  }, fail);

/** The rail's or the sidebar's bell. */
const bell = (page: Page) => page.getByTestId("notification-bell");
/** The panel's text, not the copy read out by screen readers. */
const warning = (page: Page) => page.getByText(WARNING, { exact: true });

/** Any write: an import, which needs no text field. */
async function change(page: Page) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Import data (JSON)").filter({ visible: true }).click();
  const account = { id: "acct", name: "Wallet", currency: "USD", openingBalance: 100, type: "cash" };
  const transaction = { id: "tx", type: "expense", accountId: "acct", amount: 100, currency: "USD", occurredAt: "2026-11-01", note: "Tea" };
  await (await chooser).setFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "pernce-mobile-backup", version: 2, accounts: [account], transactions: [transaction] })),
  });
}

for (const [name, width] of [["sidebar", 1280], ["rail", 800], ["phone", 390]] as const) {
  test(`${name}: failed saves open the panel once without taking focus; it offers a backup and clears by itself`, async ({ page }) => {
    await start(page, width);
    await page.goto("/app/data");
    await expect(page.getByText("Import data (JSON)")).toBeVisible();
    await page.waitForTimeout(1000);
    await failSaves(page, true);
    await change(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(warning(page)).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(page.getByRole("alert").filter({ hasText: WARNING })).toBeAttached();

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export data" }).last().click();
    expect((await download).suggestedFilename()).toMatch(/^pernce-backup-.*\.json$/);

    // Closed, it stays closed while the saves go on failing.
    await page.keyboard.press("Escape");
    await expect(warning(page)).toBeHidden();
    await page.waitForTimeout(5000);
    await expect(warning(page)).toBeHidden();

    if (width >= 768) {
      await expect(bell(page)).toHaveAccessibleName("Notifications, 1 needs attention");
      await bell(page).click();
      await expect(warning(page)).toBeVisible();
      await failSaves(page, false);
      await expect(warning(page)).toBeHidden({ timeout: 10_000 });
      await expect(page.getByText("No notifications")).toBeVisible();
      await expect(bell(page)).toHaveAccessibleName("Notifications");
    } else {
      await failSaves(page, false);
      await expect(page.getByRole("alert").filter({ hasText: WARNING })).toHaveCount(0, { timeout: 10_000 });
    }
  });
}

/** Ten transactions added long ago, and no export since. */
async function importOldData(page: Page) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Import data (JSON)").filter({ visible: true }).click();
  const account = { id: "acct", name: "Wallet", currency: "USD", openingBalance: 100, type: "cash" };
  const transactions = Array.from({ length: 10 }, (_, i) => ({
    id: `tx${i}`,
    type: "expense",
    accountId: "acct",
    amount: 100,
    currency: "USD",
    occurredAt: "2026-01-01",
    createdAt: "2026-01-01T00:00:00.000Z",
  }));
  await (await chooser).setFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "pernce-mobile-backup", version: 2, accounts: [account], transactions })),
  });
  await expect(page.getByText("10 transactions")).toBeVisible();
}

const REMINDER = "Back up your data";

for (const [name, width] of [["sidebar", 1280], ["phone", 390]] as const) {
  test(`${name}: the backup reminder waits in the bell, and Not now hides it, also after a reload`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await start(page, width);
    await page.goto("/app/data");
    await importOldData(page);
    // Leaving the page sooner than the app saves would lose the import.
    await page.waitForTimeout(1500);
    if (width < 768) await page.goto("/app/");
    const needsAttention = page.getByRole("button", { name: "Notifications, 1 needs attention" }).filter({ visible: true });
    await expect(needsAttention.first()).toBeVisible();
    // Unlike a problem, it neither opens the panel nor is read out.
    await page.waitForTimeout(1500);
    await expect(page.getByText(REMINDER)).toBeHidden();
    await expect(page.getByRole("alert").filter({ hasText: REMINDER })).toHaveCount(0);

    await needsAttention.first().click();
    await expect(page.getByText(REMINDER)).toBeVisible();
    await page.getByRole("button", { name: "Not now" }).click();
    await expect(page.getByText("No notifications")).toBeVisible();
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(bell(page).first()).toHaveAccessibleName("Notifications");
    expect(errors).toEqual([]);
  });
}

test("exporting from the backup reminder clears it, and Your data says when it was started", async ({ page }) => {
  await start(page, 1280);
  await page.goto("/app/data");
  await expect(page.getByText(/Browsers can delete site data/)).toBeVisible();
  await expect(page.getByText(/^Last export started/)).toHaveCount(0);
  await importOldData(page);
  await bell(page).click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  // Built with Google Drive backups, the reminder offers those instead.
  if (process.env.GOOGLE_WEB_CLIENT_ID) {
    await expect(panel.getByText("Turn on encrypted backups to your Google Drive.")).toBeVisible();
    await panel.getByRole("button", { name: "Turn on backups" }).click();
    await expect(page).toHaveURL(/\/app\/backups$/);
    return;
  }
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Export data" }).click();
  expect((await download).suggestedFilename()).toMatch(/^pernce-backup-.*\.json$/);
  await expect(panel.getByText("No notifications")).toBeVisible();
  await expect(page.getByText(/^Last export started/)).toBeVisible();
});

test("the panel waits while something is being typed, then opens", async ({ page }) => {
  await start(page, 1280);
  await page.goto("/app/data");
  await expect(page.getByText("Import data (JSON)")).toBeVisible();
  await page.waitForTimeout(1000);
  await failSaves(page, true);
  await change(page);
  await page.getByRole("tab", { name: "Activity" }).click();
  const search = page.getByPlaceholder("Search notes").filter({ visible: true });
  await search.click();
  // The problem has been noticed (and read out), but nothing opens.
  await expect(page.getByRole("alert").filter({ hasText: WARNING })).toBeAttached({ timeout: 20_000 });
  await search.pressSequentially("coffee", { delay: 300 });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("coffee");
  await expect(page.getByRole("dialog", { name: "Notifications" })).toBeHidden();

  await search.blur();
  await expect(page.getByRole("dialog", { name: "Notifications" })).toBeVisible();
});

test("the sidebar's panel: opens from the keyboard, Esc gives focus back, a press outside or on the bell closes it", async ({ page }) => {
  await start(page, 1280);
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await bell(page).focus();
  await page.keyboard.press("Enter");
  await expect(panel).toBeFocused();
  await expect(panel.getByText("No notifications")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(bell(page)).toBeFocused();

  await bell(page).click();
  await expect(panel).toBeVisible();
  await bell(page).click();
  await expect(panel).toBeHidden();

  await bell(page).click();
  await page.getByRole("tab", { name: "Accounts" }).click();
  await expect(panel).toBeHidden();
  await expect(page).toHaveURL(/\/app\/accounts$/);
});

test("phone: the bell is on every tab with a 44px target, and opens a sheet", async ({ page }) => {
  await start(page, 390);
  // Every tab visited keeps its own bell, and during a switch the one being
  // left can still be on top. So find the bell on top that no earlier tab
  // had, and mark it as this tab's.
  const newOnTop = (tab: string) =>
    page.evaluate((name) => {
      for (const el of document.querySelectorAll<HTMLElement>('[data-testid="notification-bell"]')) {
        const { x, y, width, height } = el.getBoundingClientRect();
        if (!el.contains(document.elementFromPoint(x + width / 2, y + height / 2))) continue;
        if (el.dataset.tab && el.dataset.tab !== name) continue;
        el.dataset.tab = name;
        return { width, height };
      }
      return null;
    }, tab);
  await expect.poll(() => newOnTop("Home")).not.toBeNull();
  for (const tab of ["Accounts", "Activity", "Insights", "Home"]) {
    await page.getByRole("tab", { name: tab }).click();
    await expect.poll(() => newOnTop(tab)).toEqual({ width: 44, height: 44 });
  }
  // Waits until the bell is still and nothing covers it.
  await page.locator('[data-testid="notification-bell"][data-tab="Home"]').click();
  await expect(page.getByText("No notifications")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).last().click();
  await expect(page.getByText("No notifications")).toBeHidden();
});
