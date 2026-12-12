// SPDX-License-Identifier: AGPL-3.0-only
import Constants from "expo-constants";
import { Platform } from "react-native";

/** The sync server new sign-ins start with: SYNC_URL from the build
 * (app.config.ts; https://api.pernce.com unless set). `same-origin` means
 * the page's own origin, for a web build served by its sync server (the
 * personal instance on Vercel); on phones it has no meaning, so the
 * sign-in screen asks for the address. */
const configured: unknown = Constants.expoConfig?.extra?.syncUrl;
export const SYNC_URL: string | null =
  typeof configured !== "string" || !configured
    ? null
    : configured !== "same-origin"
      ? configured
      : Platform.OS === "web"
        ? window.location.origin
        : null;
