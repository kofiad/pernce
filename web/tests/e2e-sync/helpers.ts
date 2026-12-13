// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type BrowserContext, type Page } from "@playwright/test";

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

/** Playwright's WebKit contexts have no OPFS, like a private window, and
 * expo-sqlite's worker doesn't start without it. The app's own data isn't
 * there (it's saved to IndexedDB), so an in-memory stand-in is enough. Runs
 * in the worker. */
function fakeOpfs() {
  type Dir = { kind: "directory"; [k: string | symbol]: unknown };
  const file = () => {
    let data = new Uint8Array(0);
    const resize = (size: number) => {
      const next = new Uint8Array(size);
      next.set(data.subarray(0, size));
      data = next;
    };
    const handle = {
      read(into: Uint8Array, { at = 0 } = {}) {
        const part = data.subarray(at, at + into.byteLength);
        into.set(part);
        return part.byteLength;
      },
      write(from: Uint8Array, { at = 0 } = {}) {
        if (at + from.byteLength > data.byteLength) resize(at + from.byteLength);
        data.set(from, at);
        return from.byteLength;
      },
      truncate: resize,
      getSize: () => data.byteLength,
      flush() {},
      close() {},
    };
    return { kind: "file", createSyncAccessHandle: async () => handle };
  };
  const dir = (): Dir => {
    const entries = new Map<string, unknown>();
    const child = (make: () => unknown) => async (name: string) => {
      if (!entries.has(name)) entries.set(name, make());
      return entries.get(name);
    };
    return {
      kind: "directory",
      getDirectoryHandle: child(dir),
      getFileHandle: child(file),
      removeEntry: async (name: string) => void entries.delete(name),
      async *[Symbol.asyncIterator]() {
        yield* entries;
      },
    };
  };
  const root = dir();
  // On the prototype (an override on the object doesn't stick), and the whole
  // of navigator.storage: WebKit on Linux has none.
  Object.defineProperty(Object.getPrototypeOf(navigator), "storage", { configurable: true, value: { getDirectory: async () => root } });
}

export async function e2ePage(browser: import("@playwright/test").Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  if (browser.browserType().name() === "webkit") {
    // The page starts the worker from a small script in a Blob: the stand-in
    // goes in front of it. (Routing the worker's file breaks blob: workers.)
    await ctx.addInitScript((prelude) => {
      const Original = Blob;
      window.Blob = class extends Original {
        constructor(parts: BlobPart[] = [], options?: BlobPropertyBag) {
          const worker = typeof parts[0] === "string" && parts[0].includes("importScripts");
          super(worker ? [prelude, ...parts] : parts, options);
        }
      };
    }, `(${fakeOpfs})();\n`);
  } else {
    // WebKit has no such permissions to grant.
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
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
