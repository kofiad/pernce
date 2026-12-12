// SPDX-License-Identifier: AGPL-3.0-only
import { saveNow } from "../db/client";
import { googleWebClientId } from "./cloudProvider";
import { DRIVE_APPDATA, googleAuthError, type GoogleResume, type GoogleReturn, type GoogleSession } from "./googleAuthShared";
import { webBase } from "./webBase";

/** Google sign-in in the browser for Drive backups (#36): OAuth 2.0's
 * token flow by full-page redirect (response_type=token), with no Google
 * script on the page.
 *
 * Why not Identity Services' popup: the web app is cross-origin isolated
 * (COOP same-origin, COEP require-corp; expo-sqlite needs
 * SharedArrayBuffer), and under COOP same-origin a popup can't hand the
 * token back to the page. So the page saves its database, goes to Google,
 * and Google sends it back to the app's root with the token in the URL
 * fragment, which never reaches a server. A note in sessionStorage says
 * what the person was doing ("resume") and where, and the app carries on
 * (googleReturn; lib/cloudBackups.ts, onboarding).
 *
 * A token lasts an hour and can't be renewed without going back to Google,
 * which only a click should do. So automatic backups use the token while it
 * lasts; after that they record "signed out" and the Backups screen asks
 * the person to sign in again (mobile/README.md, "Backups"). The token is
 * kept in localStorage until it expires, so a reload or a second tab within
 * the hour doesn't ask again. It only reaches the app's own Drive folder.
 *
 * The owner registers the redirect URI, the app's root on each origin
 * (https://pernce.com/app/, https://pernce.vercel.app/), on the web client
 * (mobile/README.md, "Backups"). */

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_KEY = "pernce.googleDrive.token";
/** The account last used, for login_hint: signing in again after the hour
 * goes to the same account without the chooser. */
const HINT_KEY = "pernce.googleDrive.account";
/** The sign-in under way: state, what to resume, and where. */
const PENDING_KEY = "pernce.googleDrive.pending";
/** A token this close to expiring is treated as expired. */
const EARLY_MS = 60_000;

type Stored = { token: string; expiresAt: number; email: string | null };
type Pending = { state: string; resume: GoogleResume; path: string };

function storage(kind: "local" | "session"): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function readJson<T>(s: Storage | null, key: string): T | null {
  try {
    const raw = s?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function read(): Stored | null {
  const stored = readJson<Stored>(storage("local"), TOKEN_KEY);
  return stored && typeof stored.token === "string" && stored.expiresAt - EARLY_MS > Date.now() ? stored : null;
}

function keep(stored: Stored) {
  try {
    storage("local")?.setItem(TOKEN_KEY, JSON.stringify(stored));
    if (stored.email) storage("local")?.setItem(HINT_KEY, stored.email);
  } catch {
    // Private mode: the token isn't kept.
  }
}

/** The app's root on this origin: where Google sends the person back. */
const redirectUri = () => `${window.location.origin}${webBase()}/`;

/** The app path the page is on, without the base. */
function appPath(): string {
  const base = webBase();
  const path = window.location.pathname.startsWith(base) ? window.location.pathname.slice(base.length) : window.location.pathname;
  return (path || "/") + window.location.search;
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The account's address, from Drive itself (the token's one scope allows it). */
async function driveEmail(token: string): Promise<string | null> {
  const res = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  const body = (await res.json()) as { user?: { emailAddress?: string } };
  return body.user?.emailAddress ?? null;
}

/** Reads Google's answer from the URL fragment, once, at load: before the
 * router sees the URL, which is put back without it. */
function arrive(): Promise<GoogleReturn | null> | null {
  if (typeof window === "undefined" || !window.location.hash) return null;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const state = params.get("state");
  if (!state || !(params.has("access_token") || params.has("error"))) return null;
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  const pending = readJson<Pending>(storage("session"), PENDING_KEY);
  storage("session")?.removeItem(PENDING_KEY);
  // Not the sign-in this tab started: ignore it.
  if (!pending || pending.state !== state) return null;
  const token = params.get("access_token");
  const scopes = (params.get("scope") ?? "").split(" ");
  // An error (access_denied: the person said no) or the scope unticked: nothing to resume.
  if (!token || !scopes.includes(DRIVE_APPDATA)) return Promise.resolve({ resume: pending.resume, path: pending.path, ok: false });
  const expiresAt = Date.now() + Number(params.get("expires_in") ?? 3600) * 1000;
  return driveEmail(token)
    .catch(() => null)
    .then((email) => {
      keep({ token, expiresAt, email });
      return { resume: pending.resume, path: pending.path, ok: true };
    });
}

const arrival = arrive();

/** Back from Google's sign-in, what to carry on with; null when this page
 * load isn't one. The same answer every call. */
export function googleReturn(): Promise<GoogleReturn | null> {
  return arrival ?? Promise.resolve(null);
}

/** Leaves for Google's sign-in. Saves the database first: the page is
 * about to go, and a change just made (such as a new recovery key's
 * values) must still be there when it comes back. Never resolves. */
async function goToGoogle(resume: GoogleResume): Promise<never> {
  if (!googleWebClientId) throw googleAuthError("signed_out", "Google Drive isn't set up in this build.");
  const state = randomState();
  const pending: Pending = { state, resume, path: appPath() };
  storage("session")?.setItem(PENDING_KEY, JSON.stringify(pending));
  await saveNow();
  const hint = storage("local")?.getItem(HINT_KEY);
  const query = new URLSearchParams({
    client_id: googleWebClientId,
    redirect_uri: redirectUri(),
    response_type: "token",
    scope: DRIVE_APPDATA,
    include_granted_scopes: "true",
    state,
    ...(hint ? { login_hint: hint } : { prompt: "select_account" }),
  });
  window.location.assign(`${AUTH_URL}?${query}`);
  return new Promise<never>(() => {});
}

export async function googleSession(signIn?: GoogleResume): Promise<GoogleSession> {
  await arrival;
  const stored = read();
  if (stored) return { token: stored.token, email: stored.email };
  if (!signIn) throw googleAuthError("signed_out");
  return goToGoogle(signIn);
}

export async function googleTokenRefused(token: string): Promise<void> {
  if (read()?.token === token) storage("local")?.removeItem(TOKEN_KEY);
}

/** Forgets the token and the account, so the next sign-in shows Google's
 * account chooser. The token isn't revoked: it only reaches the app's own
 * Drive folder and expires within the hour, and revoking would be one more
 * cross-origin request from an isolated page. */
export async function googleSignOut(): Promise<void> {
  storage("local")?.removeItem(TOKEN_KEY);
  storage("local")?.removeItem(HINT_KEY);
}
