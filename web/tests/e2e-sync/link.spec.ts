// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type BrowserContext, type Page } from "@playwright/test";

// Linking two devices by QR, driven in two real browser contexts against the
// relay server (tests/e2e-sync/server.ts). The web build can't open a camera,
// so a test-only bridge in SyncLink.tsx stands in for the scan: the page that
// shows a code publishes it on window.__PERNCE_E2E_CODE__, and the joining
// page's scan handler is exposed as window.__PERNCE_E2E_SCAN__. Both are gated
// by window.__PERNCE_E2E__, which only this test sets (an addInitScript).

declare global {
  interface Window {
    __PERNCE_E2E__?: boolean;
    __PERNCE_E2E_CODE__?: string;
    __PERNCE_E2E_SCAN__?: (code: string) => void;
  }
}

let emailSeq = 0;
const freshEmail = () => `ama-${Date.now()}-${emailSeq++}@example.com`;

// On the web the data layer is expo-sqlite over IndexedDB, which persists a
// write a short moment after it's made. Every page.goto() is a full reload, so
// before one that follows a local write (the profile, the sync identity, an
// account) we let the write reach IndexedDB first — otherwise the reload races
// it and the app comes up empty (e.g. bounced back to onboarding). ~800ms is
// the observed threshold; wait comfortably past it, after the sync push went
// out (networkidle).
async function persistWrites(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(2000);
}

async function e2ePage(browser: import("@playwright/test").Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  await ctx.addInitScript(() => {
    window.__PERNCE_E2E__ = true;
  });
  return { ctx, page: await ctx.newPage() };
}

/** First run: a name, then "Get started" (the web has no app-lock step). */
async function onboard(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Your name (optional)" }).fill(name);
  await page.getByRole("button", { name: "Get started" }).click();
  // The main app shell has a header "Add" button; onboarding doesn't.
  // (Exact, so it doesn't also match "Add account" on the Accounts screen.)
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await persistWrites(page);
}

/** The latest code the relay "emailed" (the harness records it). */
async function lastEmailCode(page: Page, email: string): Promise<string> {
  let code: string | null = null;
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`/__e2e__/last-code?email=${encodeURIComponent(email)}`);
        code = ((await res.json()) as { code: string | null }).code;
        return code;
      },
      { timeout: 10_000 },
    )
    .not.toBeNull();
  return code!;
}

/** Create and verify a sync account, leaving the page on the recovery-key
 * screen (the account already syncs by then). */
async function createSyncAccount(page: Page, email: string) {
  await page.goto("/sync-auth?mode=create");
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  await page.getByRole("textbox").last().fill(await lastEmailCode(page, email));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Save your recovery key")).toBeVisible();
  // Let the new sync identity (device keys, account) reach IndexedDB.
  await persistWrites(page);
}

/** The device name the web app derives from the browser — "Chrome on Mac"
 * locally, "Chrome on Linux" on the CI runner. Mirrors deviceName() in
 * mobile/src/lib/syncV2.ts so the device-list assertion holds on any host. */
async function webDeviceName(page: Page): Promise<string> {
  return page.evaluate(() => {
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
    const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Mac OS X/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "the web";
    return `${browser} on ${os}`;
  });
}

/** The offer screen publishes the QR on the bridge; read it back. */
async function readOfferQr(page: Page): Promise<string> {
  let qr = "";
  await expect
    .poll(async () => (qr = (await page.evaluate(() => window.__PERNCE_E2E_CODE__)) ?? ""), { timeout: 10_000 })
    .toContain("pernce-link:");
  return qr;
}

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
  await a.page.getByRole("button", { name: "Add account" }).click();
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
