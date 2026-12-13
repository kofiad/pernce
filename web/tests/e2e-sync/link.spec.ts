// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from "@playwright/test";
import { createSyncAccount, e2ePage, freshEmail, onboard, persistWrites, readOfferQr, webDeviceName } from "./helpers";

// Linking two devices by QR, driven in two real browser contexts against the
// relay server (tests/e2e-sync/server.ts). The web build can't open a camera,
// so a test-only bridge in SyncLink.tsx stands in for the scan: the page that
// shows a code publishes it on window.__PERNCE_E2E_CODE__, and the joining
// page's scan handler is exposed as window.__PERNCE_E2E_SCAN__. Both are gated
// by window.__PERNCE_E2E__, which only this test sets (an addInitScript).

test("links a second browser through the QR fallback and syncs data to it", async ({ browser }) => {
  const email = freshEmail();
  const a = await e2ePage(browser);
  const b = await e2ePage(browser);

  // A: a device with an account and one account of data to sync.
  await onboard(a.page, "Ama");
  await createSyncAccount(a.page, email);
  // Add an account through the Accounts screen (a client-side push, so the
  // form's "Add account" returns to the list on submit).
  await a.page.goto("/accounts");
  await a.page.getByRole("button", { name: "Add account" }).click();
  await a.page.getByRole("textbox", { name: "Account name" }).fill("E2E Savings");
  await a.page.getByRole("dialog").getByRole("button", { name: "Add account" }).click();
  await expect(a.page.getByText("E2E Savings")).toBeVisible();
  await persistWrites(a.page);

  // A offers a link; read its code off the bridge.
  await a.page.goto("/sync-link?role=offer");
  await expect(a.page.getByText("Link a phone").first()).toBeVisible();
  const offerQr = await readOfferQr(a.page);

  // B is a fresh device that "scans" A's code through the bridge.
  await onboard(b.page, "Kofi");
  await b.page.goto("/sync-link?role=new");
  await expect(b.page.getByText("Link with another device").first()).toBeVisible();
  await expect.poll(() => b.page.evaluate(() => typeof window.__PERNCE_E2E_SCAN__), { timeout: 10_000 }).toBe("function");
  await b.page.evaluate((qr) => window.__PERNCE_E2E_SCAN__!(qr), offerQr);

  // B shows the matching code and waits; A approves.
  await expect(b.page.getByText("Check the other device").first()).toBeVisible();
  await expect(b.page.getByText("Waiting for approval…")).toBeVisible();
  await expect(a.page.getByText(/^Link “.+”\?$/)).toBeVisible();
  await a.page.getByRole("button", { name: "They match: link" }).click();

  // B confirms the join, then its own new sync keys need to persist before
  // the reloads below (otherwise B comes back up with no sync identity).
  await expect(b.page.getByText(/^Join the account of/)).toBeVisible();
  await b.page.getByRole("button", { name: "Join", exact: true }).click();
  await persistWrites(b.page);

  // B now carries A's account: its data arrived, and it lists both devices.
  await b.page.goto("/accounts");
  await expect(b.page.getByText("E2E Savings")).toBeVisible({ timeout: 20_000 });
  await b.page.goto("/sync-devices");
  await expect(b.page.getByText("Linked devices").first()).toBeVisible();
  await expect(b.page.getByText("This device's sync keys are gone. Link it again.")).toHaveCount(0);
  // Both A and B are this browser, so both rows carry the same derived name.
  await expect(b.page.getByText(await webDeviceName(b.page))).toHaveCount(2);

  await a.ctx.close();
  await b.ctx.close();
});

test("declining on the offering device leaves the new one unlinked", async ({ browser }) => {
  const email = freshEmail();
  const a = await e2ePage(browser);
  const b = await e2ePage(browser);

  await onboard(a.page, "Ama");
  await createSyncAccount(a.page, email);
  await a.page.goto("/sync-link?role=offer");
  await expect(a.page.getByText("Link a phone").first()).toBeVisible();
  const offerQr = await readOfferQr(a.page);

  await onboard(b.page, "Kofi");
  await b.page.goto("/sync-link?role=new");
  await expect.poll(() => b.page.evaluate(() => typeof window.__PERNCE_E2E_SCAN__), { timeout: 10_000 }).toBe("function");
  await b.page.evaluate((qr) => window.__PERNCE_E2E_SCAN__!(qr), offerQr);

  // A sees the request but cancels instead of approving.
  await expect(a.page.getByText(/^Link “.+”\?$/)).toBeVisible();
  await a.page.getByRole("button", { name: "Cancel" }).click();

  // B never joins: it has no account and still offers to link.
  await b.page.goto("/sync");
  await expect(b.page.getByRole("button", { name: "Create an account" })).toBeVisible();

  await a.ctx.close();
  await b.ctx.close();
});
