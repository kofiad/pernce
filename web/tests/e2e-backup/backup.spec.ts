import { test, expect, type BrowserContext, type Page, type Route } from "@playwright/test";

// Automatic encrypted backups to Google Drive on the web (#36), end to end:
// one browser turns backups on (making a recovery key) and backs up twice;
// a fresh browser, with nothing stored, restores from the welcome screen
// with that key. Google is mocked at the network layer:
//
// - Sign-in: the app leaves for Google's OAuth page (a full-page redirect;
//   the app is cross-origin isolated, so no popup). The mock answers at
//   once with a redirect back to the app carrying a token, as if the person
//   picked their account. `signIns` keeps each request's parameters.
// - The Drive API (www.googleapis.com) is an in-memory Drive shared by both
//   browsers: list by name in appDataFolder, download, multipart create,
//   media update, and about (the account's address).
//
// Every page must finish with no console errors.

const ACCOUNT = "ama@example.com";
const DRIVE_APPDATA = "https://www.googleapis.com/auth/drive.appdata";

/** Google's OAuth page: straight back to redirect_uri with a token. */
function fakeGoogleSignIn() {
  const signIns: URLSearchParams[] = [];
  async function handle(route: Route) {
    const params = new URL(route.request().url()).searchParams;
    signIns.push(params);
    expect(params.get("response_type")).toBe("token");
    expect(params.get("scope")).toBe(DRIVE_APPDATA);
    const answer = new URLSearchParams({
      access_token: `e2e-token-${signIns.length}`,
      token_type: "Bearer",
      expires_in: "3599",
      scope: DRIVE_APPDATA,
      state: params.get("state")!,
    });
    await route.fulfill({ status: 302, headers: { Location: `${params.get("redirect_uri")}#${answer}` } });
  }
  return { signIns, handle };
}

type DriveFile = { id: string; name: string; bytes: Buffer };

/** An in-memory Drive app-data folder. `requests` keeps "METHOD path" for
 * the assertions. */
function fakeDrive() {
  const files = new Map<string, DriveFile>();
  const requests: string[] = [];
  let nextId = 1;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  };
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, headers: { ...cors, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const meta = (f: DriveFile) => ({ id: f.id, kind: "drive#file", name: f.name, mimeType: "application/octet-stream", parents: ["appDataFolder"], spaces: ["appDataFolder"] });

  /** The media part of a multipart/related upload: metadata, then bytes. */
  function multipart(body: Buffer, contentType: string): { name: string; bytes: Buffer } {
    const boundary = /boundary=([^;]+)/.exec(contentType)![1];
    const parts: Buffer[] = [];
    let at = body.indexOf(`--${boundary}`);
    while (at !== -1) {
      const next = body.indexOf(`\r\n--${boundary}`, at + 2);
      if (next === -1) break;
      const part = body.subarray(at + `--${boundary}\r\n`.length, next);
      parts.push(part.subarray(part.indexOf("\r\n\r\n") + 4));
      at = next + 2;
    }
    const metadata = JSON.parse(parts[0].toString("utf8")) as { name: string; parents?: string[] };
    expect(metadata.parents).toEqual(["appDataFolder"]);
    return { name: metadata.name, bytes: Buffer.from(parts[1]) };
  }

  async function handle(route: Route) {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    requests.push(`${req.method()} ${url.pathname}`);
    if (!/^Bearer e2e-token-\d+$/.test((await req.allHeaders()).authorization ?? "")) return json(route, { error: { code: 401, message: "Invalid Credentials" } }, 401);

    if (url.pathname === "/drive/v3/about") return json(route, { user: { emailAddress: ACCOUNT } });
    if (url.pathname === "/drive/v3/files" && req.method() === "GET") {
      expect(url.searchParams.get("spaces")).toBe("appDataFolder");
      const name = /name = '([^']+)'/.exec(url.searchParams.get("q") ?? "")?.[1];
      return json(route, { files: [...files.values()].filter((f) => !name || f.name === name).map(meta) });
    }
    const id = /^\/(?:upload\/)?drive\/v3\/files\/([^/]+)$/.exec(url.pathname)?.[1];
    if (id && req.method() === "GET" && url.searchParams.get("alt") === "media") {
      const f = files.get(id);
      return f ? route.fulfill({ status: 200, headers: { ...cors, "Content-Type": "application/octet-stream" }, body: f.bytes }) : json(route, { error: { code: 404 } }, 404);
    }
    if (url.pathname === "/upload/drive/v3/files" && req.method() === "POST") {
      const { name, bytes } = multipart(req.postDataBuffer()!, (await req.allHeaders())["content-type"]);
      const f = { id: `file-${nextId++}`, name, bytes };
      files.set(f.id, f);
      return json(route, { id: f.id });
    }
    if (id && req.method() === "PATCH") {
      const f = files.get(id);
      if (!f) return json(route, { error: { code: 404 } }, 404);
      f.bytes = Buffer.from(req.postDataBuffer()!);
      return json(route, meta(f));
    }
    return json(route, { error: { code: 400, message: `Unexpected ${req.method()} ${url.pathname}` } }, 400);
  }

  return { files, requests, handle, byName: (name: string) => [...files.values()].find((f) => f.name === name) };
}

/** A browser with Google mocked, recording console errors. */
async function googlePage(
  browser: import("@playwright/test").Browser,
  drive: ReturnType<typeof fakeDrive>,
): Promise<{ ctx: BrowserContext; page: Page; errors: string[]; signIns: URLSearchParams[] }> {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const google = fakeGoogleSignIn();
  await ctx.route("https://accounts.google.com/o/oauth2/v2/auth*", (route) => google.handle(route));
  await ctx.route("https://www.googleapis.com/**", (route) => drive.handle(route));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return { ctx, page, errors, signIns: google.signIns };
}

// The web database is expo-sqlite over IndexedDB, which persists a write a
// moment after it's made: let it land before a full reload (see e2e-sync).
async function persistWrites(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(2000);
}

test("back up to Google Drive, then restore it in a fresh browser", async ({ browser }) => {
  const drive = fakeDrive();

  // A: set up, add an account, and turn on backups.
  const a = await googlePage(browser, drive);
  await a.page.goto("/");
  await a.page.getByRole("textbox", { name: "Your name (optional)" }).fill("Ama");
  await a.page.getByRole("button", { name: "Get started" }).click();
  await expect(a.page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await persistWrites(a.page);
  await a.page.goto("/accounts");
  await a.page.getByRole("button", { name: "Add account" }).click();
  await a.page.getByRole("textbox", { name: "Account name" }).fill("Drive Savings");
  await a.page.getByRole("button", { name: "Add account" }).click();
  await expect(a.page.getByText("Drive Savings")).toBeVisible();
  await persistWrites(a.page);

  // Settings shows the Backups row on the web now (Google Drive).
  await a.page.goto("/settings");
  await a.page.getByText("Backups", { exact: true }).first().click();
  await expect(a.page.getByText("Keep an encrypted backup")).toBeVisible();
  await expect(a.page.getByText("With your Google account")).toBeVisible();
  await a.page.getByRole("button", { name: "Turn on backups" }).click();

  // No recovery key yet (no sync): M30 makes one; downloading it unlocks Continue.
  await expect(a.page.getByText("Save your recovery key").first()).toBeVisible();
  const label = await a.page.getByLabel(/^Save your recovery key: /).getAttribute("aria-label");
  const recoveryKey = label!.replace(/^Save your recovery key: /, "");
  expect(recoveryKey.replace(/[\s-]/g, "").length).toBeGreaterThanOrEqual(52);
  const download = a.page.waitForEvent("download");
  await a.page.getByRole("button", { name: "Download key" }).click();
  await download;
  await a.page.getByRole("button", { name: "Continue" }).click();

  // Turning on signs in (away to Google and back, saving the new key's
  // values first), then lands back on Backups and writes the current file.
  await expect(a.page).toHaveURL(/\/backups$/, { timeout: 15_000 });
  await expect(a.page.getByText("Backed up", { exact: true })).toBeVisible({ timeout: 15_000 });
  expect(a.signIns.length).toBe(1);
  expect(a.signIns[0].get("prompt")).toBe("select_account");
  expect(a.signIns[0].get("redirect_uri")).toMatch(/^http:\/\/localhost:\d+\/$/);
  await expect(a.page.getByText(ACCOUNT)).toBeVisible();
  await expect(a.page.getByText("Google Drive").first()).toBeVisible();
  expect(drive.byName("pernce-backup.bin")).toBeTruthy();
  expect(drive.byName("pernce-backup.prev.bin")).toBeUndefined();

  // "Back up now" again: the token is kept (no second sign-in), and the
  // first file becomes the previous generation.
  const first = Buffer.from(drive.byName("pernce-backup.bin")!.bytes);
  await a.page.getByRole("button", { name: "Back up now" }).click();
  await expect.poll(() => drive.byName("pernce-backup.prev.bin")?.bytes.equals(first)).toBe(true);
  await expect(a.page.getByText("Backed up", { exact: true })).toBeVisible();
  expect(a.signIns.length).toBe(1);
  expect(a.errors, a.errors.join("\n")).toEqual([]);
  await persistWrites(a.page);

  // After the hour the token is gone: an automatic backup can't ask, and
  // "Back up now" goes to Google again, for the same account, and comes
  // back to Backups to finish.
  await a.page.evaluate(() => localStorage.removeItem("pernce.googleDrive.token"));
  await a.page.reload();
  await expect(a.page.getByText("Backed up", { exact: true })).toBeVisible();
  const before = Buffer.from(drive.byName("pernce-backup.bin")!.bytes);
  await a.page.getByRole("button", { name: "Back up now" }).click();
  await expect.poll(() => a.signIns.length).toBe(2);
  expect(a.signIns[1].get("login_hint")).toBe(ACCOUNT);
  await expect(a.page).toHaveURL(/\/backups$/, { timeout: 15_000 });
  await expect.poll(() => drive.byName("pernce-backup.prev.bin")?.bytes.equals(before)).toBe(true);
  await expect(a.page.getByText("Backed up", { exact: true })).toBeVisible();
  expect(a.errors, a.errors.join("\n")).toEqual([]);
  await a.ctx.close();

  // B: a fresh browser. The welcome screen offers the restore.
  const b = await googlePage(browser, drive);
  await b.page.goto("/");
  await b.page.getByRole("button", { name: "Restore from Google Drive" }).click();
  // Away to Google and back; the welcome screen carries on and finds it.
  await expect(b.page.getByText("Restore your backup")).toBeVisible({ timeout: 15_000 });
  await expect(b.page.getByText(/We found an encrypted backup in your Google Drive/)).toBeVisible();
  await b.page.getByRole("textbox", { name: "Recovery key" }).fill(recoveryKey);
  await b.page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(b.page.getByRole("button", { name: "Add", exact: true })).toBeVisible({ timeout: 15_000 });
  await persistWrites(b.page);
  await b.page.goto("/accounts");
  await expect(b.page.getByText("Drive Savings")).toBeVisible();

  // The restored browser carries on backing up to the same Drive: backups
  // are on (Settings says so), and "Back up now" writes a new current file.
  await b.page.goto("/settings");
  await expect(b.page.getByText("Backups", { exact: true }).first()).toBeVisible();
  await expect(b.page.getByText("On", { exact: true }).first()).toBeVisible();
  await b.page.goto("/backups");
  await expect(b.page.getByText(ACCOUNT)).toBeVisible();
  const restoredFrom = Buffer.from(drive.byName("pernce-backup.bin")!.bytes);
  await b.page.getByRole("button", { name: "Back up now" }).click();
  await expect.poll(() => drive.byName("pernce-backup.prev.bin")?.bytes.equals(restoredFrom)).toBe(true);
  expect(b.signIns.length, "the restore's sign-in is reused").toBe(1);
  expect(b.errors, b.errors.join("\n")).toEqual([]);
  expect(drive.requests.every((r) => /^(GET|POST|PATCH) \/(upload\/)?drive\/v3\/(files|about)/.test(r))).toBe(true);
  await b.ctx.close();
});

test("an empty Drive: told so, still on the welcome screen", async ({ browser }) => {
  const drive = fakeDrive();
  const b = await googlePage(browser, drive);
  // The web shows it in the browser's own dialog (showAlert).
  const dialogs: string[] = [];
  b.page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await b.page.goto("/");
  await b.page.getByRole("button", { name: "Restore from Google Drive" }).click();
  // An empty Drive: told so, and still on the welcome screen.
  await expect.poll(() => dialogs.length, { timeout: 15_000 }).toBe(1);
  expect(dialogs[0]).toContain("No backup found");
  expect(dialogs[0]).toContain(`There’s no Pernce backup in the Google Drive of ${ACCOUNT}.`);
  await expect(b.page.getByRole("button", { name: "Restore from Google Drive" })).toBeVisible();
  // Signed out again, so trying again shows Google's account chooser.
  await b.page.getByRole("button", { name: "Restore from Google Drive" }).click();
  await expect.poll(() => b.signIns.length).toBe(2);
  expect(b.signIns[1].get("prompt")).toBe("select_account");
  expect(b.signIns[1].get("login_hint")).toBeNull();
  expect(b.errors, b.errors.join("\n")).toEqual([]);
  await b.ctx.close();
});

test("turning on where Drive already holds a backup asks first (M39h)", async ({ browser }) => {
  const drive = fakeDrive();

  /** A fresh browser: set up, open Backups, turn on, save the new key. */
  async function turnOnFresh(name: string) {
    const p = await googlePage(browser, drive);
    await p.page.goto("/");
    await p.page.getByRole("textbox", { name: "Your name (optional)" }).fill(name);
    await p.page.getByRole("button", { name: "Get started" }).click();
    await expect(p.page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
    await persistWrites(p.page);
    await p.page.goto("/backups");
    await p.page.getByRole("button", { name: "Turn on backups" }).click();
    const download = p.page.waitForEvent("download");
    await p.page.getByRole("button", { name: "Download key" }).click();
    await download;
    await p.page.getByRole("button", { name: "Continue" }).click();
    await expect(p.page).toHaveURL(/\/backups$/, { timeout: 15_000 });
    return p;
  }

  // A backs up first: nothing was there, so no question.
  const a = await turnOnFresh("Ama");
  await expect(a.page.getByText("Backed up", { exact: true })).toBeVisible({ timeout: 15_000 });
  expect(a.errors, a.errors.join("\n")).toEqual([]);
  await a.ctx.close();
  const fromA = Buffer.from(drive.byName("pernce-backup.bin")!.bytes);

  // C started fresh. Back from Google's sign-in, it names A's backup
  // before anything is written.
  const c = await turnOnFresh("Kofi");
  await expect(c.page.getByText("There’s already a backup")).toBeVisible({ timeout: 15_000 });
  await expect(c.page.getByText(/Your Google Drive holds an encrypted backup made/)).toBeVisible();
  expect(drive.byName("pernce-backup.bin")!.bytes.equals(fromA)).toBe(true);

  // Cancel leaves it, and backups off.
  await c.page.getByRole("button", { name: "Cancel" }).click();
  await expect(c.page.getByRole("button", { name: "Turn on backups" })).toBeVisible();
  expect(drive.byName("pernce-backup.bin")!.bytes.equals(fromA)).toBe(true);

  // Asked again, Replace it backs up: A's file becomes the previous one.
  await c.page.getByRole("button", { name: "Turn on backups" }).click();
  await expect(c.page.getByText("There’s already a backup")).toBeVisible({ timeout: 15_000 });
  await c.page.getByRole("button", { name: "Replace it" }).click();
  await expect(c.page.getByText("Backed up", { exact: true })).toBeVisible({ timeout: 15_000 });
  expect(drive.byName("pernce-backup.prev.bin")!.bytes.equals(fromA)).toBe(true);
  expect(c.errors, c.errors.join("\n")).toEqual([]);
  await c.ctx.close();
});
