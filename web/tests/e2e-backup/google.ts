// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type BrowserContext, type Page, type Route } from "@playwright/test";

// Google mocked at the network layer, shared by the backup e2e specs
// (backup.spec.ts, passkey.spec.ts):
//
// - Sign-in: the app leaves for Google's OAuth page (a full-page redirect;
//   the app is cross-origin isolated, so no popup). The mock answers at
//   once with a redirect back to the app carrying a token, as if the person
//   picked their account. `signIns` keeps each request's parameters.
// - The Drive API (www.googleapis.com) is an in-memory Drive shared by both
//   browsers: list by name in appDataFolder, download, multipart create,
//   media update, and about (the account's address).

export const ACCOUNT = "ama@example.com";
const DRIVE_APPDATA = "https://www.googleapis.com/auth/drive.appdata";

/** Google's OAuth page: straight back to redirect_uri with a token. */
export function fakeGoogleSignIn() {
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
export function fakeDrive() {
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
export async function googlePage(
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
export async function persistWrites(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(2000);
}

