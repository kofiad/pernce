// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from "@playwright/test";
import { createSyncAccount, e2ePage, freshEmail, lastEmailCode, onboard, persistWrites } from "./helpers";

// Two browsers and no phone (#77): the second one joins with the email code
// and the recovery key while the first stays linked, after the relay has
// deleted everything the first one sent (server.ts, /__e2e__/expire). The
// rest of the history comes once the first browser is opened again.

async function addAccount(page: Page, name: string) {
  await page.goto("/accounts");
  await page.getByRole("button", { name: "Add account" }).click();
  await page.getByRole("textbox", { name: "Account name" }).fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Add account" }).click();
  await expect(page.getByText(name)).toBeVisible();
  await persistWrites(page);
}

/** The first browser, linked, with "Old savings" older than the relay keeps;
 * closed, so it can't answer until the test opens it again. */
async function firstBrowser(page: Page) {
  const email = freshEmail();
  await onboard(page, "Ama");
  await createSyncAccount(page, email);
  const label = await page.getByLabel(/^Save your recovery key: /).getAttribute("aria-label");
  const recoveryKey = /: ([0-9A-Z-]{64})$/.exec(label ?? "")?.[1];
  expect(recoveryKey, "the recovery key on screen").toBeTruthy();
  await addAccount(page, "Old savings");
  await page.goto("about:blank");
  const pruned = (await (await page.request.get("/__e2e__/expire")).json()) as { batches: number };
  expect(pruned.batches).toBeGreaterThan(0);
  return { email, recoveryKey: recoveryKey! };
}

/** W35, the code step, then W35a. */
async function joinWithRecoveryKey(page: Page, email: string, recoveryKey: string) {
  await expect(page.getByText("Add this browser").first()).toBeVisible();
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  await page.getByRole("textbox").last().fill(await lastEmailCode(page, email));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("textbox", { name: "Recovery key" }).fill(recoveryKey);
  await expect(page.getByRole("switch", { name: "Log out all other devices" })).not.toBeChecked();
  await page.getByRole("button", { name: "Add this browser" }).click();
}

test("adds a second browser from the Sync page and gets the older history later", async ({ browser }, testInfo) => {
  const a = await e2ePage(browser);
  const b = await e2ePage(browser);
  const errors: string[] = [];
  for (const { page } of [a, b]) {
    page.on("pageerror", (e) => {
      // WebKit reports a request cut off by the test's next goto() this way.
      if (!/due to access control checks/.test(e.message)) errors.push(e.message);
    });
  }
  const shot = async (name: string) => {
    await b.page.waitForTimeout(500); // dialogs fade in
    await b.page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  };
  const { email, recoveryKey } = await firstBrowser(a.page);

  await onboard(b.page, "Ama");
  await b.page.goto("/sync");
  await expect(b.page.getByRole("button", { name: "Use your recovery key" })).toBeVisible();
  await shot("W13");
  await b.page.getByRole("button", { name: "Use your recovery key" }).click();
  await joinWithRecoveryKey(b.page, email, recoveryKey);

  // In, and waiting: not an error, and not "Up to date".
  await expect(b.page.getByText("Waiting for older history")).toBeVisible();
  await expect(b.page.getByText("Recent changes synced")).toBeVisible();
  await expect(b.page.getByText("Couldn’t sync")).toHaveCount(0);
  await shot("W31b");

  // The way out if the other device is gone; this one only waits.
  await b.page.getByRole("button", { name: "I no longer have that device" }).click();
  await expect(b.page.getByText("Only if it’s gone for good")).toBeVisible();
  await shot("W31c");
  await b.page.getByRole("button", { name: "Keep waiting" }).click();
  await expect(b.page.getByText("Only if it’s gone for good")).toHaveCount(0);

  // Still waiting after a reload.
  await persistWrites(b.page);
  await b.page.goto("/sync");
  await expect(b.page.getByText("Waiting for older history")).toBeVisible();

  // The first browser opens: it's still linked, and hands the history over.
  await a.page.goto("/sync");
  await expect(a.page.getByText("Up to date")).toBeVisible();
  await persistWrites(a.page);
  await b.page.getByRole("button", { name: "Sync now" }).click();
  await expect(b.page.getByText("Waiting for older history")).toHaveCount(0, { timeout: 20_000 });
  await expect(b.page.getByText("Up to date")).toBeVisible();
  await persistWrites(b.page);
  await b.page.goto("/accounts");
  await expect(b.page.getByText("Old savings")).toBeVisible();

  // And back: both stay linked and in step.
  await addAccount(b.page, "New on B");
  await a.page.goto("/accounts");
  await expect(a.page.getByText("New on B")).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
  await a.ctx.close();
  await b.ctx.close();
});

test("a first run joins from under the link code and keeps the account's own profile", async ({ browser }, testInfo) => {
  const a = await e2ePage(browser);
  const b = await e2ePage(browser);
  const { email, recoveryKey } = await firstBrowser(a.page);

  await b.page.goto("/");
  await b.page.getByRole("textbox", { name: "Your name (optional)" }).fill("Placeholder");
  await b.page.getByRole("button", { name: "Link with another device" }).click();
  await expect(b.page.getByText(/^Expires in/)).toBeVisible();
  await b.page.screenshot({ path: testInfo.outputPath("first-run-link.png") });
  await b.page.getByRole("button", { name: "Use your recovery key" }).click();
  await joinWithRecoveryKey(b.page, email, recoveryKey);
  // The app opens at once, without the history.
  await expect(b.page.getByRole("button", { name: "Add", exact: true })).toBeVisible({ timeout: 20_000 });
  await persistWrites(b.page);

  await a.page.goto("/sync");
  await expect(a.page.getByText("Up to date")).toBeVisible();
  await persistWrites(a.page);
  await b.page.goto("/sync");
  await b.page.getByRole("button", { name: "Sync now" }).click();
  await expect(b.page.getByText("Up to date")).toBeVisible({ timeout: 20_000 });
  await persistWrites(b.page);
  await b.page.goto("/accounts");
  await expect(b.page.getByText("Old savings")).toBeVisible();
  for (const { page } of [a, b]) {
    await page.goto("/settings");
    await expect(page.getByText("Ama").first()).toBeVisible();
    await expect(page.getByText("Placeholder")).toHaveCount(0);
  }
  await a.ctx.close();
  await b.ctx.close();
});

test("a browser that lost its keys links again with the recovery key and doesn't wait for itself", async ({ browser }) => {
  const { ctx, page } = await e2ePage(browser);
  const { email, recoveryKey } = await firstBrowser(page);
  await page.goto("/__e2e__/last-code?email=ping"); // same origin, without the app
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.deleteDatabase("pernce-sync");
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      }),
  );
  await page.goto("/sync");
  await expect(page.getByText("This device’s sync keys are gone")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Link again" }).click();
  // The sheet's, not the Sync page's behind it: that one starts afresh.
  await page.getByRole("dialog").getByRole("button", { name: "Use your recovery key" }).click();
  await joinWithRecoveryKey(page, email, recoveryKey);
  await expect(page.getByText("Up to date")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Waiting for older history")).toHaveCount(0);
  await persistWrites(page);
  await page.goto("/accounts");
  await expect(page.getByText("Old savings")).toBeVisible();
  await ctx.close();
});
