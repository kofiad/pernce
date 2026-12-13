import { defineConfig } from "@playwright/test";

// The sync end-to-end browser test: it links two browser contexts of the
// personal web build through the real relay server (tests/e2e-sync/server.ts
// on in-memory libSQL). Build the e2e bundle first:
// `pnpm run build:app:e2e` (the test:e2e-sync script and CI do). Chromium,
// plus the linking specs (QR and recovery key) in WebKit, Safari's engine: it
// stores the device keys differently, and the specs reload, which is when
// they'd be lost. storage.spec.ts is there too: Playwright's WebKit has no
// OPFS, like a private window.
//
// The port is fixed: the e2e bundle bakes SYNC_URL=http://localhost:3010, so
// the app in the browser talks to this server.
const PORT = 3010;

export default defineConfig({
  testDir: ".",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", testMatch: ["link.spec.ts", "recovery-key.spec.ts", "storage.spec.ts"], use: { browserName: "webkit" } },
  ],
  webServer: {
    // Playwright runs this from the config file's directory (tests/e2e-sync),
    // so server.ts is right here — not tests/e2e-sync/server.ts again.
    command: `pnpm exec tsx server.ts`,
    url: `http://localhost:${PORT}/__e2e__/last-code?email=ping`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    // start-over.spec.ts needs the public relay's start-over delay (D6).
    env: { PORT: String(PORT), SYNC_START_OVER_DELAY_MS: String(72 * 3_600_000) },
  },
});
