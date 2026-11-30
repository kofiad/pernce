import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

// The update that gives currencies their own decimals (mobile migration
// 0006), on the web: the saved database of the version before, opened by
// this build. The migration's own rules are tested in
// mobile/src/db/isoDecimals.test.ts.
test.use({ serviceWorkers: "block" });

type Rows = {
  accounts: { id: string; currency: string; opening: number }[];
  expenses?: { id: string; account: string; currency: string; amount: number; note: string; deleted?: 1 }[];
};

/** A database file as that version saved it. Amounts are in hundredths. */
function oldDatabase(rows: Rows): number[] {
  const dir = mkdtempSync(join(tmpdir(), "pernce-"));
  try {
    const file = join(dir, "old.db");
    const script = join(import.meta.dirname, "fixtures", "old-database.mjs");
    execFileSync("node", ["--no-warnings=ExperimentalWarning", "--experimental-sqlite", script, file, JSON.stringify(rows)]);
    return [...readFileSync(file)];
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** Saves `bytes` where the app keeps its database. */
async function save(page: Page, bytes: number[]) {
  await page.goto("/privacy");
  await page.evaluate(async (data) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("pernce", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("snapshots");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("snapshots", "readwrite");
      tx.objectStore("snapshots").put(new Uint8Array(data), "pernce.db");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, bytes);
}

const saved = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open("pernce");
      req.onsuccess = () => resolve(req.result);
    });
    const bytes = await new Promise<Uint8Array>((resolve) => {
      const req = db.transaction("snapshots").objectStore("snapshots").get("pernce.db");
      req.onsuccess = () => resolve(req.result);
    });
    db.close();
    return [...bytes];
  });

const visible = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();

for (const [name, width] of [["wide", 1280], ["phone", 390]] as const) {
  test(`${name}: the update rounds yen, shows what changed once, and keeps the originals`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(/currency-api/, (route) => route.abort());
    await page.setViewportSize({ width, height: 900 });
    await save(
      page,
      oldDatabase({
        accounts: [
          { id: "jpy", currency: "JPY", opening: 1500_75 },
          { id: "kwd", currency: "KWD", opening: 1_23 },
        ],
        expenses: [
          { id: "ramen", account: "jpy", currency: "JPY", amount: 980_55, note: "Ramen" },
          { id: "gone", account: "jpy", currency: "JPY", amount: 5_55, note: "Deleted before", deleted: 1 },
        ],
      }),
    );

    await page.goto("/app/");
    await expect(visible(page, "Some amounts were rounded")).toBeVisible();
    // 1500.75 - 980.55 = 520.20, and 1501 - 981 = 520.
    await expect(visible(page, "JPY 520.20 → 520")).toBeVisible();
    await expect(visible(page, "JPY 1,500.75 → 1,501")).toBeVisible();
    await expect(visible(page, "JPY 980.55 → 981")).toBeVisible();
    await expect(visible(page, "Ramen · Sep 14 · JPY wallet")).toBeVisible();
    await expect(visible(page, "2 rounded amounts")).toBeVisible();
    await expect(page.getByText("Deleted before")).toHaveCount(0);
    await expect(page.getByRole("tab")).toHaveCount(0);

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export original amounts" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^pernce-original-amounts-.*\.csv$/);
    const csv = readFileSync(await file.path(), "utf8");
    expect(csv.split("\n")).toHaveLength(4);
    expect(csv).toContain("transaction,ramen,amount,2026-09-14,Ramen,JPY wallet,JPY,980.55,98055,981,no");
    expect(csv).toContain("5.55,555,6,yes");

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(visible(page, "Total net worth")).toBeVisible();
    await expect(visible(page, "JPY 520")).toBeVisible();
    await expect(visible(page, "KWD 1.230")).toBeVisible();
    await page.waitForTimeout(1500);

    // Once: not after a reload, and the amounts aren't converted again.
    await page.goto("/app/");
    await expect(visible(page, "JPY 520")).toBeVisible();
    await expect(visible(page, "KWD 1.230")).toBeVisible();
    await page.goto("/app/data");
    await visible(page, "Rounded amounts").click();
    await expect(visible(page, "JPY 980.55 → 981")).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("amounts are typed with the currency's decimals, and a point in yen is an error", async ({ page }) => {
  await page.route(/currency-api/, (route) => route.abort());
  await page.setViewportSize({ width: 390, height: 900 });
  await save(
    page,
    oldDatabase({
      accounts: [
        { id: "jpy", currency: "JPY", opening: 5000_00 },
        { id: "kwd", currency: "KWD", opening: 5_00 },
      ],
    }),
  );
  // Nothing was rounded, so there's nothing to review.
  await page.goto("/app/");
  await expect(visible(page, "JPY 5,000")).toBeVisible();

  await page.goto("/app/transaction?type=expense&accountId=jpy");
  const amount = page.getByLabel("Amount").filter({ visible: true }).first();
  await amount.pressSequentially("100.55");
  await expect(amount).toHaveValue("100.55");
  await page.getByRole("button", { name: /^(Add|Save) / }).last().click();
  await expect(visible(page, "JPY has no decimal places")).toBeVisible();

  await page.goto("/app/transaction?type=expense&accountId=kwd");
  await page.getByLabel("Amount").filter({ visible: true }).first().pressSequentially("1.234");
  await page.getByRole("button", { name: /^(Add|Save) / }).last().click();
  await expect(visible(page, "Balance KWD 3.766")).toBeVisible();
  await page.waitForTimeout(1500);
  await page.goto("/app/accounts");
  await expect(visible(page, "KWD 3.766")).toBeVisible();
  await expect(visible(page, "JPY 5,000")).toBeVisible();
});

test("an amount too large to convert stops the update, and the saved data isn't touched", async ({ page }) => {
  const before = oldDatabase({
    accounts: [
      { id: "jpy", currency: "JPY", opening: 1500_75 },
      { id: "kwd", currency: "KWD", opening: 900719925474100 },
    ],
  });
  await save(page, before);
  await page.goto("/app/");
  await expect(page.getByText(/Couldn.t open the local database/)).toBeVisible();
  await page.waitForTimeout(3000);
  expect(await saved(page)).toEqual(before);
});
