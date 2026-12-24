// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// The privacy notice at /privacy (design frames S03, S04).

test("covers the app, sync, email, encrypted backups, analytics, exchange rates and hosting", async ({ page }) => {
  const response = await page.goto("/privacy");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("Privacy notice: Pernce");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://pernce.com/privacy");
  const main = page.getByRole("main");
  for (const text of [
    "pernce.com doesn’t use analytics, and neither does the app",
    "jsDelivr",
    "currency-api.pages.dev",
    "the set of dates is the same for everyone, never chosen from your transactions",
    "Cloudflare Web Analytics was on for pernce.com until 29 November 2026",
    "Cloudflare hosts pernce.com",
    "only your recovery key, or your passkey if you add one, opens them. We never receive them",
    "our relay server at api.pernce.com, which Cloudflare runs",
    "The server deletes them after 30 days",
    "They’re sent through Zoho Mail",
    "your linked devices wake each other through Expo’s push service",
    "a wake-up that holds nothing of yours",
    "your own iCloud Drive (iPhone and iPad) or Google Drive (Android and the web)",
  ]) {
    await expect(main).toContainText(text);
  }
  expect(await main.getByRole("link").evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).href))).toEqual([
    "https://www.cloudflare.com/privacypolicy/",
    "https://www.zoho.com/privacy.html",
    "https://policies.google.com/privacy",
    "https://www.apple.com/legal/privacy/",
    "https://expo.dev/privacy",
  ]);
});

test("runs no scripts, even if Cloudflare adds its analytics script", async ({ page }) => {
  const beacon = "https://static.cloudflareinsights.com/beacon.min.js/v0123abc";
  await page.route("**/privacy", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    expect(body).not.toContain("<script");
    await route.fulfill({ response, body: body.replace("</body>", `<script type="module" src="${beacon}"></script></body>`) });
  });
  let loaded = false;
  await page.route("https://static.cloudflareinsights.com/**", async (route) => {
    loaded = true;
    await route.fulfill({ contentType: "text/javascript", body: "" });
  });
  const blocked = page.waitForEvent("console", (m) => m.text().includes(beacon));
  await page.goto("/privacy");
  await blocked;
  expect(loaded).toBe(false);
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`layout and accessibility at ${width} ${colorScheme}`, async ({ browser, baseURL }) => {
      const context = await browser.newContext({ colorScheme, viewport: { width, height: 900 } });
      const page = await context.newPage();
      const problems: string[] = [];
      const origins = new Set<string>();
      page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && problems.push(m.text()));
      page.on("pageerror", (e) => problems.push(String(e)));
      page.on("request", (r) => origins.add(new URL(r.url()).origin));
      await page.goto("/privacy");
      await page.evaluate(() => document.fonts.ready);
      expect(problems).toEqual([]);
      expect([...origins]).toEqual([baseURL]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect((await page.locator("main section").first().boundingBox())!.width).toBeLessThanOrEqual(720);
      // S03: GitHub sits beside Open the app, at the end of the nav.
      const cta = (await page.locator(".nav-cta").boundingBox())!;
      const nav = (await page.locator(".lp-nav").boundingBox())!;
      expect(Math.round(cta.x + cta.width)).toBe(Math.round(nav.x + nav.width));
      if (width >= 1024) {
        const github = (await page.locator(".lp-nav").getByRole("link", { name: "GitHub" }).boundingBox())!;
        expect(Math.round(cta.x - (github.x + github.width))).toBe(32);
      }
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "best-practice"]).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      await context.close();
    });
  }
}
