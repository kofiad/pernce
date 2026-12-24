// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("every link into the app goes to /app/", async ({ page }) => {
  await page.goto("/");
  const hrefs = await page
    .getByRole("link", { name: /^(Open (the )?app|Start free in your browser)$/ })
    .evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect(hrefs.length).toBeGreaterThanOrEqual(4);
  expect(new Set(hrefs)).toEqual(new Set(["/app/"]));
  await page.locator(".hero-copy").getByRole("link", { name: "Start free in your browser" }).click();
  await expect(page).toHaveURL(/\/app\/$/);
});

test("GitHub, changelog and in-page anchors", async ({ page }) => {
  await page.goto("/");
  const gh = await page.getByRole("link", { name: /GitHub/ }).evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect(new Set(gh)).toEqual(new Set(["https://github.com/kofiad/pernce"]));
  await expect(page.getByRole("link", { name: /changelog/i }).first()).toHaveAttribute(
    "href",
    "https://github.com/kofiad/pernce/blob/main/CHANGELOG.md",
  );
  for (const [name, id] of [["Features", "#features"], ["Privacy", "#privacy"], ["Open source", "#open-source"]]) {
    await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name })).toHaveAttribute("href", id);
    await expect(page.locator(id)).toHaveCount(1);
  }
});

test("the footer links to the privacy notice, and its logo links back", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "Privacy notice" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy notice");
  await page.getByRole("link", { name: "Pernce", exact: true }).first().click();
  await expect(page).toHaveURL(/:8788\/$/);
});

test("the phone apps are a caption, not badges; the APK links to the latest release", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".store")).toHaveCount(0);
  await expect(page.locator(".apps-note")).toHaveText("On Android, download the APK. The iPhone app is on the way.");
  await expect(page.getByRole("link", { name: /iPhone|Android|App Store|Google Play/ })).toHaveCount(0);
  const apk = page.getByRole("link", { name: "download the APK" });
  await expect(apk).toHaveCount(1);
  // Whatever the latest version is, so the page never points at an old one.
  await expect(apk).toHaveAttribute("href", "https://github.com/kofiad/pernce/releases/latest");
  expect((await apk.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("no mention of Claude Code, no analytics", async ({ page }) => {
  await page.goto("/");
  const html = (await page.content()).toLowerCase();
  expect(html).not.toContain("claude");
  expect(html).not.toMatch(/google-analytics|gtag|plausible|segment\.com|cloudflareinsights|web analytics/);
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test(`accessibility (axe, WCAG AA) at ${width} ${colorScheme}`, async ({ browser }) => {
      const context = await browser.newContext({ colorScheme, viewport: { width, height: 900 } });
      const page = await context.newPage();
      await page.goto("/");
      await page.evaluate(() => document.fonts.ready);
      for (const tab of ["Accounts", "Net worth", "Budgets", "Insights"]) {
        await page.getByRole("tab", { name: tab }).click();
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "best-practice"]).analyze();
        expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), tab).toEqual([]);
      }
      await context.close();
    });
  }
}

// The AGPL asks that people using the app over a network be offered its
// source: Settings ends with the link (design about-caption, M23/W12).
test("the app's Settings offers its source code", async ({ page, context }) => {
  await context.route("https://github.com/**", (route) => route.fulfill({ body: "source" }));
  await page.goto("/app/");
  await page.getByRole("textbox", { name: "Your name (optional)" }).fill("Ama");
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  const link = page.getByRole("link", { name: /Source code · AGPL-3\.0/ });
  await expect(link).toBeVisible();
  const opened = context.waitForEvent("page");
  await link.click();
  expect((await opened).url()).toBe("https://github.com/kofiad/pernce");
});
