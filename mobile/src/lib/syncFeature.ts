// SPDX-License-Identifier: AGPL-3.0-only
import Constants from "expo-constants";

/** The sync server new sign-ins start with: SYNC_URL from the build
 * (app.config.ts; https://api.pernce.com unless set). */
const configured: unknown = Constants.expoConfig?.extra?.syncUrl;
export const SYNC_URL: string | null = typeof configured === "string" && configured ? configured : null;
