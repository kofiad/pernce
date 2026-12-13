// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from "@playwright/test";
import { fakeDrive, googlePage, persistWrites } from "./google";

// Passkey-protected backups on the web (#37), end to end in Chromium with
// a virtual authenticator that does PRF (WebAuthn's hmac-secret), standing
// in for iCloud Keychain or Google Password Manager. Google Drive is mocked
// as in backup.spec.ts. The relying party on localhost is localhost
// (passkeysShared.ts passkeyRpId).
//
// A "new device signed in to the same password manager" is this browser
// with all of the site's data wiped: the passkey stays in the
// authenticator, nothing else does.

const PASSKEY_LABEL = "pernce-backup-passkey-v1";

async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    credentials: async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials,
  };
}

/** Everything the site keeps (IndexedDB, storage, caches, the service
 * worker), as on a new device. */
async function wipeSite(page: Page) {
  const origin = new URL(page.url()).origin;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
}

test("a passkey protects the backups, and restores them alone on a new device", async ({ browser }) => {
  const drive = fakeDrive();
  const a = await googlePage(browser, drive);
  const auth = await virtualAuthenticator(a.page);

  await a.page.goto("/");
  await a.page.getByRole("textbox", { name: "Your name (optional)" }).fill("Ama");
  await a.page.getByRole("button", { name: "Get started" }).click();
  await expect(a.page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await persistWrites(a.page);
  await a.page.goto("/accounts");
  await a.page.getByRole("button", { name: "Add account" }).click();
  await a.page.getByRole("textbox", { name: "Account name" }).fill("Passkey Savings");
  await a.page.getByRole("dialog").getByRole("button", { name: "Add account" }).click();
  await expect(a.page.getByText("Passkey Savings")).toBeVisible();
  await persistWrites(a.page);

  // M39a with "Also protect with a passkey" (the browser does PRF).
  await a.page.goto("/backups");
  await expect(a.page.getByText("Keep an encrypted backup")).toBeVisible();
  const alsoPasskey = a.page.getByRole("switch", { name: "Also protect with a passkey" });
  await expect(alsoPasskey).not.toBeChecked();
  await alsoPasskey.click();
  await expect(alsoPasskey).toBeChecked();
  await a.page.getByRole("button", { name: "Turn on backups" }).click();
  await expect(a.page.getByText("Save your recovery key").first()).toBeVisible();
  const download = a.page.waitForEvent("download");
  await a.page.getByRole("button", { name: "Download key" }).click();
  await download;
  await a.page.getByRole("button", { name: "Continue" }).click();

  // The passkey is made (one resident credential for localhost), then the
  // sign-in, then the first backup, which carries both methods.
  await expect(a.page).toHaveURL(/\/backups$/, { timeout: 15_000 });
  await expect(a.page.getByText("Backed up", { exact: true })).toBeVisible({ timeout: 15_000 });
  const creds = await auth.credentials();
  expect(creds).toHaveLength(1);
  expect(creds[0].rpId).toBe("localhost");
  expect(creds[0].isResidentCredential).toBe(true);
  expect(drive.byName("pernce-backup.bin")!.bytes.includes(PASSKEY_LABEL)).toBe(true);

  // M39e: "Protected by" with the recovery key always on and the passkey on.
  await expect(a.page.getByText("Always on")).toBeVisible();
  await expect(a.page.getByRole("switch", { name: "Passkey" })).toBeChecked();
  await expect(a.page.getByText(/Your recovery key still opens every backup/)).toBeVisible();
  expect(a.errors, a.errors.join("\n")).toEqual([]);
  await persistWrites(a.page);

  // A new device: nothing of the site left, the passkey still in the keychain.
  await wipeSite(a.page);
  await a.page.goto("/");
  await a.page.getByRole("button", { name: "Restore from Google Drive" }).click();
  await expect(a.page.getByText("Restore your backup")).toBeVisible({ timeout: 15_000 });
  await a.page.getByRole("button", { name: "Use a passkey instead" }).click();
  await expect(a.page.getByRole("button", { name: "Add", exact: true })).toBeVisible({ timeout: 15_000 });
  await persistWrites(a.page);
  await a.page.goto("/accounts");
  await expect(a.page.getByText("Passkey Savings")).toBeVisible();

  // It carries on with the same keys: the passkey is on here too, and a new
  // backup has both methods again (it was sealed to the recovery key's
  // values the backup carried, with no recovery key typed).
  await a.page.goto("/backups");
  await expect(a.page.getByRole("switch", { name: "Passkey" })).toBeChecked();
  const restoredFrom = Buffer.from(drive.byName("pernce-backup.bin")!.bytes);
  await a.page.getByRole("button", { name: "Back up now" }).click();
  await expect.poll(() => drive.byName("pernce-backup.prev.bin")?.bytes.equals(restoredFrom)).toBe(true);
  const fresh = drive.byName("pernce-backup.bin")!.bytes;
  expect(fresh.includes(PASSKEY_LABEL)).toBe(true);

  // Turning the passkey off: later backups have the recovery key only.
  await a.page.getByRole("switch", { name: "Passkey" }).click();
  await expect(a.page.getByRole("switch", { name: "Passkey" })).not.toBeChecked();
  await a.page.getByRole("button", { name: "Back up now" }).click();
  await expect.poll(() => drive.byName("pernce-backup.bin")!.bytes.includes(PASSKEY_LABEL)).toBe(false);
  expect(a.errors, a.errors.join("\n")).toEqual([]);
  await a.ctx.close();
});

test("where the browser can't do PRF, there is no passkey anywhere, and no error (M39g)", async ({ browser }) => {
  const drive = fakeDrive();
  const b = await googlePage(browser, drive);
  await b.ctx.addInitScript(() => {
    const pkc = (window as unknown as { PublicKeyCredential?: { getClientCapabilities?: () => Promise<Record<string, boolean>> } }).PublicKeyCredential;
    if (pkc) pkc.getClientCapabilities = async () => ({ "extension:prf": false });
  });
  await b.page.goto("/");
  await b.page.getByRole("textbox", { name: "Your name (optional)" }).fill("Kofi");
  await b.page.getByRole("button", { name: "Get started" }).click();
  await expect(b.page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await persistWrites(b.page);
  await b.page.goto("/backups");
  await expect(b.page.getByText("Keep an encrypted backup")).toBeVisible();
  await expect(b.page.getByText("Also protect with a passkey")).toHaveCount(0);
  await b.page.getByRole("button", { name: "Turn on backups" }).click();
  const download = b.page.waitForEvent("download");
  await b.page.getByRole("button", { name: "Download key" }).click();
  await download;
  await b.page.getByRole("button", { name: "Continue" }).click();
  await expect(b.page.getByText("Backed up", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(b.page.getByText("Always on")).toBeVisible();
  await expect(b.page.getByRole("switch", { name: "Passkey" })).toHaveCount(0);
  expect(drive.byName("pernce-backup.bin")!.bytes.includes(PASSKEY_LABEL)).toBe(false);
  expect(b.errors, b.errors.join("\n")).toEqual([]);
  await b.ctx.close();
});
