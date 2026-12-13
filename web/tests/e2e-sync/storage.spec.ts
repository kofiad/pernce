// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { e2ePage, onboard, persistWrites } from "./helpers";

// Where the web app's database lives (mobile/README.md, "Web"): in memory,
// saved to IndexedDB. OPFS only holds databases from old versions, so the
// app has to work in a browser without it (#80), and still has to move an
// old database out of it in one that has it.

async function addAccount(page: Page, name: string) {
  await page.goto("/accounts");
  await page.getByRole("button", { name: "Add account" }).click();
  await page.getByRole("textbox", { name: "Account name" }).fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Add account" }).click();
  await expect(page.getByText(name)).toBeVisible();
  await persistWrites(page);
}

const hasOpfs = (page: Page) =>
  page.evaluate(() =>
    navigator.storage?.getDirectory
      ? navigator.storage.getDirectory().then(
          () => true,
          () => false,
        )
      : false,
  );

const BLOCKED = "e2e-no-opfs";

/** Makes OPFS refuse to open, in the page and, in front of its script, in
 * the worker, while localStorage has BLOCKED. */
const blockOpfs = (ctx: BrowserContext) =>
  ctx.addInitScript((flag) => {
    if (!localStorage.getItem(flag)) return;
    const none = () => {
      Object.defineProperty(StorageManager.prototype, "getDirectory", {
        configurable: true,
        value: () => Promise.reject(new DOMException("It was determined that certain files are unsafe for access.", "SecurityError")),
      });
    };
    none();
    const Original = Blob;
    window.Blob = class extends Original {
      constructor(parts: BlobPart[] = [], options?: BlobPropertyBag) {
        const worker = typeof parts[0] === "string" && parts[0].includes("importScripts");
        super(worker ? [`(${none})();\n`, ...parts] : parts, options);
      }
    };
  }, BLOCKED);

/** A page of the same origin that doesn't run the app. */
const outsideTheApp = (page: Page) => page.goto("/__e2e__/last-code?email=ping");

test("opens without OPFS and keeps its data over a reload", async ({ browser, browserName }) => {
  const { ctx, page } = await e2ePage(browser);
  if (browserName !== "webkit") {
    await blockOpfs(ctx);
    await outsideTheApp(page);
    await page.evaluate((flag) => localStorage.setItem(flag, "1"), BLOCKED);
  }
  await onboard(page, "Ama");
  expect(await hasOpfs(page), "this browser is meant to have no OPFS").toBe(false);
  await addAccount(page, "Kept without OPFS");
  await page.reload();
  await expect(page.getByText("Kept without OPFS")).toBeVisible();
  // It can still be written to after being loaded from the saved copy.
  await addAccount(page, "Added after the reload");
  await page.reload();
  await expect(page.getByText("Kept without OPFS")).toBeVisible();
  await expect(page.getByText("Added after the reload")).toBeVisible();
  await ctx.close();
});

/** Puts the saved copy where old versions kept it, as the only copy. */
async function moveToOpfs(page: Page) {
  await outsideTheApp(page);
  await page.evaluate(async () => {
    const request = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const idb = await request(indexedDB.open("pernce"));
    // eslint-disable-next-line no-restricted-syntax -- IndexedDB's transaction, not D1's
    const snapshots = () => idb.transaction("snapshots", "readwrite").objectStore("snapshots");
    const image = await request<Uint8Array<ArrayBuffer>>(snapshots().get("pernce.db"));
    await request(snapshots().clear());
    idb.close();

    // A pool file: the path, the open flags and a digest of both, then the
    // database from byte 4096 (mobile/src/db/legacyPool.ts).
    const header = new Uint8Array(4096);
    header.set(new TextEncoder().encode("/perance.db"));
    const view = new DataView(header.buffer);
    view.setUint32(512, 0x100 | 6); // a main database, opened read-write
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (const value of header.subarray(0, 516)) {
      h1 = Math.imul(h1 ^ value, 2654435761);
      h2 = Math.imul(h2 ^ value, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    view.setUint32(516, h1 >>> 0, true);
    view.setUint32(520, h2 >>> 0, true);

    const root = await navigator.storage.getDirectory();
    await root.removeEntry("expo-sqlite", { recursive: true }).catch(() => {});
    const pool = await root.getDirectoryHandle("expo-sqlite", { create: true });
    const out = await (await pool.getFileHandle("old-file", { create: true })).createWritable();
    await out.write(header);
    await out.write(image);
    await out.close();
  });
}

test("finds the old database later if OPFS didn't open the first time", async ({ browser, browserName }) => {
  test.skip(browserName === "webkit", "Playwright's WebKit has no OPFS");
  const { ctx, page } = await e2ePage(browser);
  await blockOpfs(ctx);
  await onboard(page, "Ama");
  await addAccount(page, "From the old version");
  await moveToOpfs(page);
  await page.evaluate((flag) => localStorage.setItem(flag, "1"), BLOCKED);
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Your name (optional)" })).toBeVisible();
  await persistWrites(page); // the empty database is saved by now

  await outsideTheApp(page);
  await page.evaluate((flag) => localStorage.removeItem(flag), BLOCKED);
  await page.goto("/accounts");
  await expect(page.getByText("From the old version")).toBeVisible();
  await persistWrites(page);
  await page.reload();
  await expect(page.getByText("From the old version")).toBeVisible();
  await ctx.close();
});

test("moves a database an old version kept in OPFS", async ({ browser, browserName }) => {
  test.skip(browserName === "webkit", "Playwright's WebKit has no OPFS");
  const { ctx, page } = await e2ePage(browser);
  await onboard(page, "Ama");
  await addAccount(page, "From the old version");
  await moveToOpfs(page);

  await page.goto("/accounts");
  await expect(page.getByText("From the old version")).toBeVisible();
  await persistWrites(page);
  await page.reload();
  await expect(page.getByText("From the old version")).toBeVisible();
  await ctx.close();
});

test("says what to try when the browser gives it no storage at all", async ({ browser }) => {
  const { ctx, page } = await e2ePage(browser);
  await ctx.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("Storage is turned off.", "SecurityError");
    };
  });
  await page.goto("/");
  await expect(page.getByText("Try again in a normal window if this one is private, or update your browser.")).toBeVisible();
  await expect(page.getByText("Storage is turned off.")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("no-storage.png") });
  await ctx.close();
});

test("a second tab is told to close the first, not to change browser", async ({ browser }) => {
  const { ctx, page } = await e2ePage(browser);
  await onboard(page, "Ama");
  const second = await ctx.newPage();
  await second.goto("/");
  await expect(second.getByText("Pernce is open in another tab. Close that tab to use it here.")).toBeVisible();
  await expect(second.getByText("update your browser")).toHaveCount(0);
  await ctx.close();
});
