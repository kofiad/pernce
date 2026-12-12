// SPDX-License-Identifier: AGPL-3.0-only
import { googleAuthError, type GoogleResume, type GoogleReturn, type GoogleSession } from "./googleAuthShared";

/** Google sign-in for Drive backups (#36). Android and the web have their
 * own files (googleAuth.android.ts, googleAuth.web.ts); this one is what iOS
 * and the Node tests get: iOS backs up to iCloud, so it never signs in to
 * Google, and the sign-in library isn't linked there. */

/** A Drive token. `signIn` allows a sign-in screen (and, on the web, says
 * what to carry on with after it); without it, only a session that already
 * exists is used, else it throws "signed_out". */
export async function googleSession(_signIn?: GoogleResume): Promise<GoogleSession> {
  throw googleAuthError("signed_out", "Google sign-in isn't available here.");
}

/** Drive refused this token (401): drop it, so the next call gets a new one. */
export async function googleTokenRefused(_token: string): Promise<void> {}

/** Signs out, so the next interactive sign-in can pick another account. */
export async function googleSignOut(): Promise<void> {}

/** Only the web signs in by leaving the page; nothing comes back here. */
export async function googleReturn(): Promise<GoogleReturn | null> {
  return null;
}
