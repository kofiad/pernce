// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from "@playwright/test";

// The store app's saved database, through the real build: that it can grow
// after a reopen (which fails without mobile/patches/expo-sqlite/sqlite-api.ts,
// so this also covers metro.config.js applying it), and that damaged copies
// are kept.

async function onboard(page: Page) {
  await page.goto("/app/");
  await page.locator("input").first().fill("Persona");
  await page.getByText("Get started").click();
  await expect(page.getByText("Total net worth").first()).toBeVisible();
}

/** A backup with `count` transactions, about 1 KB each. */
function backup(run: number, count: number) {
  return JSON.stringify({
    format: "pernce-mobile-backup",
    version: 2,
    accounts: [{ id: "acct", name: "Wallet", currency: "USD", openingBalance: 0, type: "cash" }],
    transactions: Array.from({ length: count }, (_, i) => ({
      id: `tx-${run}-${i}`,
      type: "expense",
      accountId: "acct",
      amount: 100,
      currency: "USD",
      occurredAt: "2026-11-01",
      note: `${run}-${i} `.padEnd(1000, "x"),
    })),
  });
}

async function importBackup(page: Page, run: number, count: number) {
  await page.goto("/app/data");
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Import data (JSON)").click();
  await (await chooser).setFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(backup(run, count)) });
  await expect(page.getByText(`${count} transactions`).first()).toBeVisible({ timeout: 30_000 });
}

/** Reads or changes the records the app keeps in IndexedDB. */
const snapshot = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("pernce");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const objects = db.transaction("snapshots").objectStore("snapshots");
    const get = <T>(req: IDBRequest<T>) => new Promise<T>((resolve) => (req.onsuccess = () => resolve(req.result)));
    const [bytes, keys] = await Promise.all([get<Uint8Array | undefined>(objects.get("pernce.db")), get(objects.getAllKeys())]);
    db.close();
    if (!bytes) return { size: 0, expected: 0, keys: keys.map(String) };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const pageSize = view.getUint16(16) === 1 ? 65536 : view.getUint16(16);
    return { size: bytes.length, expected: pageSize * view.getUint32(28), keys: keys.map(String) };
  });

test("a reopened database grows, is saved whole, and reopens, more than once", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await onboard(page);
  await page.waitForTimeout(1500);
  let before = (await snapshot(page)).size;
  expect(before).toBeGreaterThan(0);

  for (const run of [1, 2]) {
    await importBackup(page, run, 300); // page.goto() reopens the database first
    await expect.poll(async () => (await snapshot(page)).size, { timeout: 15_000 }).toBeGreaterThan(before + 250_000);
    const saved = await snapshot(page);
    expect(saved.size).toBe(saved.expected);
    before = saved.size;
  }
  await page.goto("/app/data");
  await expect(page.getByText(/\b600 rows\b/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("a damaged saved copy isn't opened or replaced: it downloads unchanged, and Start fresh keeps it", async ({ page }) => {
  await onboard(page);
  await page.waitForTimeout(1500);
  // From a page without the app, so nothing saves over it.
  await page.goto("/robots.txt");
  const size = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open("pernce");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("snapshots", "readwrite");
    const objects = tx.objectStore("snapshots");
    const cut = await new Promise<Uint8Array>((resolve) => {
      const req = objects.get("pernce.db");
      req.onsuccess = () => resolve((req.result as Uint8Array).slice(0, -4096));
    });
    objects.put(cut, "pernce.db");
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    return cut.length;
  });

  await page.goto("/app/");
  await expect(page.getByText("Your saved data is damaged")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByText("Download damaged copy").click();
  expect((await download).suggestedFilename()).toBe("pernce-damaged.db");
  expect((await snapshot(page)).size).toBe(size);

  await page.getByRole("button", { name: "Start fresh" }).click();
  await expect(page.getByText("Get started")).toBeVisible();
  expect((await snapshot(page)).keys.filter((k) => k.startsWith("damaged-"))).toHaveLength(1);
});

test("a damaged copy from before the rename isn't hidden behind an empty database", async ({ page }) => {
  await page.goto("/robots.txt");
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open("perance", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("snapshots");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("snapshots", "readwrite");
    tx.objectStore("snapshots").put(new Uint8Array([1, 2, 3]), "perance.db");
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  for (let visit = 0; visit < 2; visit++) {
    await page.goto("/app/");
    await expect(page.getByText("Your saved data is damaged")).toBeVisible();
    expect((await snapshot(page)).keys).toEqual([]);
  }
  await page.getByRole("button", { name: "Start fresh" }).click();
  await expect(page.getByText("Get started")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Get started")).toBeVisible();
});

test("Delete all data also deletes the copy from before the rename", async ({ page }) => {
  await onboard(page);
  await page.waitForTimeout(1500);
  await page.goto("/robots.txt");
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open("perance", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("snapshots");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("snapshots", "readwrite");
    tx.objectStore("snapshots").put(new Uint8Array([1, 2, 3]), "perance.db");
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  const oldKeys = () =>
    page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const req = indexedDB.open("perance");
        req.onsuccess = () => resolve(req.result);
      });
      const req = db.transaction("snapshots").objectStore("snapshots").getAllKeys();
      const keys = await new Promise<IDBValidKey[]>((resolve) => (req.onsuccess = () => resolve(req.result)));
      db.close();
      return keys.map(String);
    });
  await page.goto("/app/settings");
  await page.getByText("Delete local data").filter({ visible: true }).first().click();
  expect(await oldKeys()).toEqual(["perance.db"]);
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page.getByText("Get started")).toBeVisible();
  await expect.poll(oldKeys).toEqual([]);
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByText("Get started")).toBeVisible();
});
