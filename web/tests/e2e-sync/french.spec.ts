// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from "@playwright/test";
import { e2ePage, freshEmail, lastEmailCode, persistWrites } from "./helpers";

// The sync screens in French, on a phone-sized and a wide window: the words
// are there, no English is left, and the longer text still fits.

/** English that only the sync screens use; none of it may show. */
const ENGLISH = /\b(sync(ed)?|device|recovery key|linked|encrypted|log out|account|cancel|server|browser)\b/i;

async function checkScreen(page: Page, name: string, shot: (name: string) => string) {
  await page.waitForTimeout(400); // fonts and the sheet's slide-in
  await page.screenshot({ path: shot(name), fullPage: true });
  const text = await page.evaluate(() => document.body.innerText);
  expect.soft(text.split("\n").filter((line) => ENGLISH.test(line)), `${name}: English text`).toEqual([]);
  const wide = await page.evaluate(() => {
    const seen = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    return [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((e) => seen(e) && e.childElementCount === 0 && (e.textContent ?? "").trim() !== "")
      .filter((e) => e.getBoundingClientRect().right > innerWidth + 1 || (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0))
      .map((e) => e.textContent);
  });
  // An address is cut with "…" on purpose.
  expect.soft(wide.filter((text) => !text?.includes("@")), `${name}: text cut off`).toEqual([]);
}

for (const [size, viewport] of [
  ["phone", { width: 360, height: 780 }],
  ["wide", { width: 1280, height: 860 }],
] as const) {
  test(`sync is in French (${size})`, async ({ browser }, info) => {
    const { ctx, page } = await e2ePage(browser, { locale: "fr-FR", viewport });
    const shot = (name: string) => info.outputPath(`${size}-${name}.png`);
    const email = freshEmail();

    await page.goto("/");
    await page.getByRole("button", { name: "Commencer" }).click();
    await expect(page.getByRole("button", { name: "Ajouter", exact: true })).toBeVisible();
    await persistWrites(page);

    await page.goto("/sync");
    await expect(page.getByText("Synchronisez vos appareils")).toBeVisible();
    await checkScreen(page, "intro", shot);
    await page.goto("/sync-link?role=new");
    await expect(page.getByText(/^Expire dans/)).toBeVisible();
    await checkScreen(page, "link", shot);
    // Big enough for a phone's camera to read off a screen, and all in view.
    const plate = page.getByLabel("Code de liaison").locator("svg").first();
    const box = (await plate.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(size === "wide" ? 328 : 246);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    for (const mode of ["add", "recover", "start-over"]) {
      await page.goto(`/sync-auth?mode=${mode}`);
      await expect(page.getByRole("button", { name: "Envoyer le code" })).toBeVisible();
      await checkScreen(page, mode, shot);
    }

    // The recovery key step comes before the code is checked.
    await page.goto("/sync-auth?mode=add");
    await page.getByRole("textbox", { name: "E-mail" }).fill(email);
    await page.getByRole("button", { name: "Envoyer le code" }).click();
    await expect(page.getByText("Consultez vos e-mails")).toBeVisible();
    await page.getByRole("textbox").last().fill("000000");
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText("Saisissez votre clé de récupération")).toBeVisible();
    await checkScreen(page, "recovery-key", shot);

    await page.goto("/sync-auth?mode=create");
    await page.getByRole("textbox", { name: "E-mail" }).fill(email);
    await page.getByRole("button", { name: "Envoyer le code" }).click();
    await expect(page.getByText("Consultez vos e-mails")).toBeVisible();
    const code = await lastEmailCode(page, email);
    await page.getByRole("textbox").last().fill(code === "000000" ? "111111" : "000000");
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText("Ce code est incorrect ou a expiré. Demandez-en un nouveau.")).toBeVisible();
    await checkScreen(page, "wrong-code", shot);
    await page.getByRole("textbox").last().fill(code);
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText("Enregistrez votre clé de récupération")).toBeVisible();
    await persistWrites(page);

    await page.goto("/sync");
    await expect(page.getByText("Synchroniser", { exact: true })).toBeVisible();
    await checkScreen(page, "status", shot);
    await page.getByRole("button", { name: "Déconnecter cet appareil" }).click();
    await expect(page.getByText(/C’est votre seul appareil relié/)).toBeVisible();
    await checkScreen(page, "log-out", shot);
    await page.goto("/sync-devices");
    await expect(page.getByText(/Ce navigateur/)).toBeVisible();
    await checkScreen(page, "devices", shot);
    await page.goto("/sync-link?role=offer");
    await expect(page.getByText(/^Expire dans/)).toBeVisible();
    await checkScreen(page, "offer", shot);
    await page.goto("/settings");
    await expect(page.getByText("Synchronisation").first()).toBeVisible();
    await checkScreen(page, "settings", shot);
    await ctx.close();
  });
}
