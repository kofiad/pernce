// SPDX-License-Identifier: AGPL-3.0-only
import Constants from "expo-constants";
import { Platform } from "react-native";

/** Which cloud automatic backups go to on this platform (M39): iCloud Drive
 * on iPhone and iPad (#35), Google Drive on Android and the web (#36). Kept
 * apart from lib/cloudBackups.ts, with no native imports, so
 * lib/backgroundWork.ts can read it without an import cycle.
 *
 * Google Drive needs the build's OAuth client ID (GOOGLE_WEB_CLIENT_ID,
 * app.config.ts; mobile/README.md, "Backups"). A build without one, such as
 * a fork that hasn't set up Google, has no automatic backups off iOS: the
 * Backups screen and its entry points stay hidden, and the encrypted file on
 * Your data is the way to back up. So has an iOS build signed with a free
 * Apple ID (IOS_FREE_TEAM), which can't use iCloud. */

const clientId: unknown = Constants.expoConfig?.extra?.googleWebClientId;

/** The Google OAuth "Web application" client ID, or null when not set. */
export const googleWebClientId: string | null = typeof clientId === "string" && clientId ? clientId : null;

/** An iOS build signed with a free Apple ID: no iCloud, push or passkeys. */
export const iosFreeTeam: boolean = Platform.OS === "ios" && Constants.expoConfig?.extra?.iosFreeTeam === true;

export type CloudProvider = "icloud" | "gdrive";

export const cloudProvider: CloudProvider | null =
  Platform.OS === "ios" ? (iosFreeTeam ? null : "icloud") : (Platform.OS === "android" || Platform.OS === "web") && googleWebClientId ? "gdrive" : null;

export const cloudBackupsSupported = cloudProvider !== null;
