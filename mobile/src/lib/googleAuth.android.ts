// SPDX-License-Identifier: AGPL-3.0-only
import { GoogleSignin } from "@react-native-google-signin/google-signin";
import { googleWebClientId } from "./cloudProvider";
import { DRIVE_APPDATA, googleAuthError, type GoogleResume, type GoogleReturn, type GoogleSession } from "./googleAuthShared";

/** Google sign-in on Android for Drive backups (#36), with
 * @react-native-google-signin/google-signin (its free, "original" API).
 * Google matches the app to its Android OAuth client by package name and
 * signing certificate (mobile/README.md, "Backups"); the web client ID is
 * passed too, as the library expects. Play services keep the session and
 * renew tokens, so automatic and background backups sign in silently. */

let configured = false;
function configure() {
  if (configured) return;
  GoogleSignin.configure({ scopes: [DRIVE_APPDATA], ...(googleWebClientId ? { webClientId: googleWebClientId } : {}) });
  configured = true;
}

export async function googleSession(signIn?: GoogleResume): Promise<GoogleSession> {
  configure();
  let user = GoogleSignin.getCurrentUser();
  if (!user) {
    const silent = await GoogleSignin.signInSilently().catch(() => null);
    if (silent?.type === "success") user = silent.data;
  }
  if (!user) {
    if (!signIn) throw googleAuthError("signed_out");
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const result = await GoogleSignin.signIn();
    if (result.type !== "success") throw googleAuthError("cancelled");
    user = result.data;
  }
  const { accessToken } = await GoogleSignin.getTokens();
  return { token: accessToken, email: user.user.email ?? null };
}

export async function googleTokenRefused(token: string): Promise<void> {
  configure();
  await GoogleSignin.clearCachedAccessToken(token).catch(() => {});
}

export async function googleSignOut(): Promise<void> {
  configure();
  await GoogleSignin.signOut().catch(() => {});
}

/** Only the web signs in by leaving the page; nothing comes back here. */
export async function googleReturn(): Promise<GoogleReturn | null> {
  return null;
}
