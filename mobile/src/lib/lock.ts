// SPDX-License-Identifier: AGPL-3.0-only
import * as LocalAuthentication from "expo-local-authentication";
import type { DB } from "../data/db";
import type { Messages } from "../i18n";
import { getMeta, setMeta } from "../data/meta";

/** App lock: biometrics where available (Face ID needs the usage string in
 * app.json, which the app's own builds include), always with the device
 * passcode as a fallback. */

export function isLockEnabled(db: DB) {
  return getMeta(db, "app_lock") === "1";
}

export function setLockEnabled(db: DB, enabled: boolean) {
  setMeta(db, "app_lock", enabled ? "1" : null);
}

/** Whether the device has any way to authenticate (passcode counts). */
export async function canUseLock() {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

export async function authenticate(t: Messages, promptMessage = t.lock.unlockPrompt) {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage,
    fallbackLabel: t.lock.usePasscode,
    disableDeviceFallback: false,
  });
  return result.success;
}

/** How long the app can sit in the background before it locks again.
 * The default leaves time for the share sheet and document picker, which
 * background the app on Android, so an export doesn't lock mid-way. */
export const LOCK_AFTER = [0, 60_000, 300_000] as const;

export function getLockAfter(db: DB): number {
  const stored = getMeta(db, "lock_after");
  const ms = Number(stored);
  return stored !== null && (LOCK_AFTER as readonly number[]).includes(ms) ? ms : 60_000;
}

export function setLockAfter(db: DB, ms: number) {
  setMeta(db, "lock_after", String(ms));
}

export function lockAfterLabel(ms: number, t: Messages) {
  return t.lock.after[ms] ?? t.lock.after[60_000];
}

export type LockMethod = "faceId" | "touchId" | "face" | "fingerprint" | "biometrics" | "passcode";

/** What unlocks the app on this device, for the App lock row's value
 * (M23: "Face ID"). Biometrics only count when enrolled; otherwise the
 * passcode does it. Null when the device has no way to authenticate.
 * The supported types describe the hardware, not what is enrolled: an
 * iPhone has one of Face ID or Touch ID, but an Android phone with both
 * may have only one set up, so it says "Biometrics" rather than guess. */
export async function lockMethod(ios: boolean): Promise<LockMethod | null> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  if (level === LocalAuthentication.SecurityLevel.NONE) return null;
  if (level === LocalAuthentication.SecurityLevel.SECRET) return "passcode";
  const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
  const face = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
  const finger = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
  if (ios) return face ? "faceId" : finger ? "touchId" : "passcode";
  if (face && finger) return "biometrics";
  return face ? "face" : finger ? "fingerprint" : "passcode";
}
