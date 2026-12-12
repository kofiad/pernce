// SPDX-License-Identifier: AGPL-3.0-only
/** What the Google sign-in modules share (lib/googleAuth*.ts, #36). */

/** The one scope Drive backups use: the app's own hidden folder in the
 * user's Drive, which Google lists as non-sensitive. Nothing else in the
 * user's Drive is visible to the app. */
export const DRIVE_APPDATA = "https://www.googleapis.com/auth/drive.appdata";

/** A token for Drive, and the account it belongs to when known. */
export type GoogleSession = { token: string; email: string | null };

/** What to carry on with after a sign-in that leaves the page (the web
 * redirects to Google and back, lib/googleAuth.web.ts): "backup" backs up,
 * "turnOn" turns automatic backups on and backs up, "restore" looks in
 * Drive on the welcome screen. Phones sign in in place and ignore it. */
export type GoogleResume = "backup" | "turnOn" | "restore";

/** Back from Google's sign-in page: what to carry on with, where it was
 * asked from (an app path), and whether a token came back. */
export type GoogleReturn = { resume: GoogleResume; path: string; ok: boolean };

/** signed_out: no session, and the call wasn't allowed to ask (automatic
 * backups never open a sign-in). cancelled: the person closed or refused
 * the sign-in, which isn't a failure worth showing. */
export type GoogleAuthErrorCode = "signed_out" | "cancelled";

export function googleAuthError(code: GoogleAuthErrorCode, message?: string): Error & { code: GoogleAuthErrorCode } {
  return Object.assign(new Error(message ?? code), { code });
}

export function isSignInCancelled(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "cancelled";
}

/** For a button's catch: a closed sign-in ends quietly, anything else
 * goes on to the caller. */
export function ignoreCancelled(e: unknown): void {
  if (!isSignInCancelled(e)) throw e;
}
