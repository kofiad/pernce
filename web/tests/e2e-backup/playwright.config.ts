import { defineConfig } from "@playwright/test";

// The Google Drive backup end-to-end browser test (#36): back up from one
// browser, restore in a fresh one. Google is mocked at the network layer
// (Identity Services' script and the Drive API, in backup.spec.ts); the
// app itself is the personal web build the sync e2e uses, served by the same
// harness (../e2e-sync/server.ts). Build it first: `pnpm run build:app:e2e`
// (it bakes in a test GOOGLE_WEB_CLIENT_ID). Chromium only.
//
// Its own port, so it can run beside the sync e2e. Nothing here syncs, so the
// bundle's SYNC_URL (port 3010) is never called.
const PORT = 3011;

export default defineConfig({
  testDir: ".",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    // Run from this directory (tests/e2e-backup).
    command: `pnpm exec tsx ../e2e-sync/server.ts`,
    url: `http://localhost:${PORT}/__e2e__/last-code?email=ping`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: { PORT: String(PORT) },
  },
});
