// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from "@playwright/test";

// Encrypted backups in the store build (issue #34; M25d, M25e, M30). The
// first Back up now shows a new recovery key once; Continue stays disabled
// until the key is saved (a .txt download on the web), and leaving before
// Continue keeps nothing, so no backup is sealed to a key nobody saved.

async function start(page: Page, withData = true) {
  await page.goto("/app/");
  await page.locator("input").first().fill("Persona");
  await page.getByText("Get started").click();
  await expect(page.getByText("Total net worth").first()).toBeVisible();
  // Within the app, not by reload: the web build saves to IndexedDB after a
  // short delay, which a reload could beat.
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.getByText("Import data", { exact: true }).click();
  await expect(page.getByText("Back up now")).toBeVisible();
  if (!withData) return;
  // Some data to back up: one account and one transaction, imported.
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Import data (JSON)").click();
  const account = { id: "acct", name: "Wallet", currency: "USD", openingBalance: 100, type: "cash" };
  const transaction = { id: "tx", type: "expense", accountId: "acct", amount: 100, currency: "USD", occurredAt: "2026-11-01", note: "Tea" };
  await (await chooser).setFiles({
    name: "data.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "pernce-mobile-backup", version: 2, accounts: [account], transactions: [transaction] })),
  });
  await expect(page.getByText("Imported Pernce export")).toBeVisible();
}

const continueButton = (page: Page) => page.getByRole("button", { name: "Continue", exact: true }).filter({ visible: true });
/** The visible key screen's key (the stack keeps earlier screens mounted). */
const shownKey = async (page: Page) =>
  (await page.getByLabel(/^Save your recovery key: /).filter({ visible: true }).getAttribute("aria-label"))!.replace("Save your recovery key: ", "");

test("the recovery key gates Continue, and the backup it makes restores with that key", async ({ page, browser }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await start(page);

  // Leaving the key screen before Continue keeps no key: the next Back up
  // now shows a different one.
  await page.getByText("Back up now").filter({ visible: true }).click();
  await expect(page.getByText("Save your recovery key")).toBeVisible();
  const firstKey = await shownKey(page);
  await expect(continueButton(page)).toBeDisabled();
  // Away (the Settings crumb) and back, in the app: a reload could drop the
  // import, which the web build saves to IndexedDB after a short delay.
  await page.getByRole("link", { name: "Settings" }).first().click();
  await page.getByText("Import data", { exact: true }).click();
  await page.getByText("Back up now").filter({ visible: true }).click();
  const key = await shownKey(page);
  expect(key).not.toBe(firstKey);

  // Download key saves it as a .txt; Continue turns on, and the backup
  // downloads next.
  await expect(continueButton(page)).toBeDisabled();
  await continueButton(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("key-unsaved.png") });
  const keyDownload = page.waitForEvent("download");
  await page.getByText("Download key").filter({ visible: true }).click();
  const keyFile = await keyDownload;
  expect(keyFile.suggestedFilename()).toBe("pernce-recovery-key.txt");
  expect(await (await keyFile.createReadStream()).toArray().then((b) => Buffer.concat(b).toString())).toContain(key);
  await expect(continueButton(page)).toBeEnabled();
  const backupDownload = page.waitForEvent("download");
  await continueButton(page).click();
  const backup = await backupDownload;
  expect(backup.suggestedFilename()).toMatch(/^pernce-backup-\d{4}-\d{2}-\d{2}\.pernce$/);
  const bytes = Buffer.concat(await (await backup.createReadStream()).toArray());
  expect(bytes.subarray(0, 8).toString()).toBe("PERNCEBK");
  await expect(page.getByText(/Last backup started/)).toBeVisible();

  // The key was kept: the next Back up now goes straight to the file.
  const again = page.waitForEvent("download");
  await page.getByText("Back up now").filter({ visible: true }).click();
  await again;
  await expect(page.getByText("Save your recovery key").filter({ visible: true })).toHaveCount(0);

  // The file restores on another device (a fresh browser profile) with the
  // saved key; a wrong key is refused first.
  const other = await (await browser.newContext()).newPage();
  other.on("pageerror", (e) => errors.push(e.message));
  await start(other, false);
  const chooser = other.waitForEvent("filechooser");
  await other.getByText("Restore encrypted backup").click();
  await (await chooser).setFiles({ name: "backup.pernce", mimeType: "application/octet-stream", buffer: bytes });
  const wrong = key.replace(/^./, (ch) => (ch === "A" ? "B" : "A"));
  await other.getByLabel("Recovery key").fill(wrong);
  await other.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(other.getByText(/doesn.t open this backup|recovery key/).first()).toBeVisible();
  await other.getByLabel("Recovery key").fill(key);
  await other.getByRole("button", { name: "Restore", exact: true }).click();
  const report = other.getByText("Imported Pernce export");
  await expect(report).toBeVisible();
  await expect(other.getByText(/1 account · .*1 transaction\b/)).toBeVisible();
  await report.scrollIntoViewIfNeeded();
  await other.screenshot({ path: test.info().outputPath("after-restore.png") });
  expect(errors).toEqual([]);
});
