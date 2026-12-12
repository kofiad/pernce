// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from "@playwright/test";
import { createSyncAccount, e2ePage, freshEmail, lastEmailCode, onboard, persistWrites } from "./helpers";

// The start-over delay (D6, docs/sync-v2-plan.md 4.7) in two real browser
// contexts against the relay server, which runs with a 72-hour delay
// (SYNC_START_OVER_DELAY_MS in playwright.config.ts): a fresh browser asks
// to start over with only the email code, the linked browser sees it on its
// Sync screen and cancels it, and the requester is told so.

test("a linked device sees a scheduled start over and cancels it", async ({ browser }, testInfo) => {
  const email = freshEmail();
  const a = await e2ePage(browser);
  const b = await e2ePage(browser);
  const errors: string[] = [];
  for (const page of [a.page, b.page]) page.on("pageerror", (e) => errors.push(e.message));

  // A: a linked device.
  await onboard(a.page, "Ama");
  await createSyncAccount(a.page, email);

  // B: knows only the email, and asks to start over.
  await onboard(b.page, "Stranger");
  await b.page.goto("/sync-auth?mode=start-over");
  await b.page.getByRole("textbox", { name: "Email" }).fill(email);
  await b.page.getByRole("button", { name: "Send code" }).click();
  await expect(b.page.getByText("Check your email")).toBeVisible();
  await b.page.getByRole("textbox").last().fill(await lastEmailCode(b.page, email));
  await b.page.getByRole("button", { name: "Continue" }).click();
  await b.page.getByRole("button", { name: "Erase and start over" }).click();
  await expect(b.page.getByText("Start over scheduled")).toBeVisible();
  await expect(b.page.getByText(/any device still linked can cancel it/)).toBeVisible();
  await b.page.screenshot({ path: testInfo.outputPath("requester-scheduled.png") });
  await persistWrites(b.page);

  // A: opening Sync syncs, and the account state names the start over.
  await a.page.goto("/sync");
  await expect(a.page.getByText("A start over is scheduled")).toBeVisible({ timeout: 20_000 });
  await a.page.screenshot({ path: testInfo.outputPath("linked-banner.png") });
  await a.page.getByRole("button", { name: "Cancel the start over" }).click();
  await expect(a.page.getByText("A start over is scheduled")).toHaveCount(0, { timeout: 20_000 });

  // B: coming back to it (a reload resumes the waiting step), it learns it
  // was cancelled.
  await b.page.goto("/sync-auth?mode=start-over");
  await expect(b.page.getByText("Start over scheduled")).toBeVisible();
  await b.page.getByRole("button", { name: "Finish starting over" }).click();
  await expect(b.page.getByText(/cancelled from one of your other devices/)).toBeVisible();
  await b.page.screenshot({ path: testInfo.outputPath("requester-cancelled.png") });

  // A is still linked and syncing.
  await a.page.goto("/sync");
  await expect(a.page.getByText("The cloud copy was reset")).toHaveCount(0);
  expect(errors).toEqual([]);

  await a.ctx.close();
  await b.ctx.close();
});
