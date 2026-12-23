// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type BrowserContext, type BrowserContextOptions, type Page } from "@playwright/test";

// Shared by the sync end-to-end specs (tests/e2e-sync). The web build can't
// open a camera, so a test-only bridge in SyncLink.tsx stands in for the
// scan: the page that shows a code publishes it on window.__PERNCE_E2E_CODE__,
// and the joining page's scan handler is exposed as window.__PERNCE_E2E_SCAN__.
// Both are gated by window.__PERNCE_E2E__, which only these tests set.

declare global {
  interface Window {
    __PERNCE_E2E__?: boolean;
    __PERNCE_E2E_QUIET__?: number;
    __PERNCE_E2E_CODE__?: string;
    __PERNCE_E2E_SCAN__?: (code: string) => void;
  }
}

let emailSeq = 0;
export const freshEmail = () => `ama-${Date.now()}-${emailSeq++}@example.com`;

// On the web the data layer is expo-sqlite over IndexedDB, which persists a
// write a short moment after it's made. Every page.goto() is a full reload, so
// before one that follows a local write (the profile, the sync identity, an
// account) we let the write reach IndexedDB first: otherwise the reload races
// it and the app comes up without it (back at onboarding, or not linked).
//
// How long that takes depends on the machine (a join keeps WebKit busy for
// seconds in CI), so this waits for the page to go quiet (countQuietTicks).
// The app checks for unsaved writes every 2 s; QUIET_TICKS is past that.
const QUIET_TICKS = 30;
export async function persistWrites(page: Page) {
  await page.waitForFunction((n) => (window.__PERNCE_E2E_QUIET__ ?? 0) >= n, QUIET_TICKS, { polling: 100, timeout: 45_000 });
}

/** Runs in the page: counts 100 ms ticks since the last request or database
 * save. Ticks rather than time, because a page busy in SQLite looks quiet
 * from outside but doesn't tick. */
function countQuietTicks() {
  let open = 0;
  window.__PERNCE_E2E_QUIET__ = 0;
  setInterval(() => {
    window.__PERNCE_E2E_QUIET__ = open > 0 ? 0 : window.__PERNCE_E2E_QUIET__! + 1;
  }, 100);
  const begin = () => {
    open++;
    window.__PERNCE_E2E_QUIET__ = 0;
  };
  const end = () => {
    open--;
    window.__PERNCE_E2E_QUIET__ = 0;
  };
  const originalFetch = window.fetch;
  window.fetch = (...args) => {
    begin();
    return originalFetch(...args).finally(end);
  };
  const originalTransaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (...args) {
    const tx = originalTransaction.apply(this, args);
    begin();
    tx.addEventListener("complete", end);
    tx.addEventListener("abort", end);
    return tx;
  };
}

/** Playwright's WebKit contexts have no OPFS, like a private window (#80). */
export async function e2ePage(browser: import("@playwright/test").Browser, options?: BrowserContextOptions): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext(options);
  // WebKit has no such permissions to grant.
  if (browser.browserType().name() !== "webkit") await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  await ctx.addInitScript(() => {
    window.__PERNCE_E2E__ = true;
  });
  await ctx.addInitScript(countQuietTicks);
  return { ctx, page: await ctx.newPage() };
}

/** First run: a name, then "Get started" (the web has no app-lock step). */
export async function onboard(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Your name (optional)" }).fill(name);
  await page.getByRole("button", { name: "Get started" }).click();
  // The main app shell has a header "Add" button; onboarding doesn't.
  // (Exact, so it doesn't also match "Add account" on the Accounts screen.)
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await persistWrites(page);
}

/** The latest code the relay "emailed" (the harness records it). */
export async function lastEmailCode(page: Page, email: string): Promise<string> {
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
export async function createSyncAccount(page: Page, email: string) {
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
export async function webDeviceName(page: Page): Promise<string> {
  return page.evaluate(() => {
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
    const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Mac OS X/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "the web";
    return `${browser} on ${os}`;
  });
}

/** The offer screen publishes the QR on the bridge; read it back. */
export async function readOfferQr(page: Page): Promise<string> {
  let qr = "";
  await expect
    .poll(async () => (qr = (await page.evaluate(() => window.__PERNCE_E2E_CODE__)) ?? ""), { timeout: 10_000 })
    .toContain("pernce-link:");
  return qr;
}
