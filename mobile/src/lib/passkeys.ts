// SPDX-License-Identifier: AGPL-3.0-only
import { fromBase64Url, toBase64Url } from "@pernce/core";
import * as ExpoCrypto from "expo-crypto";
import { Platform } from "react-native";
import * as Passkeys from "react-native-passkeys";
import Constants from "expo-constants";
import { iosFreeTeam } from "./cloudProvider";
import { addBackupPasskey, passkeyFailure, passkeyRpId, passkeyUser, unlockBackupPasskey, type PasskeyDriver } from "./passkeysShared";

/** Passkeys on iOS and Android (#37), through react-native-passkeys
 * (ASAuthorization on iOS, Credential Manager on Android). PRF needs iOS 18
 * or Android 14 (API 34); anywhere older, and in an iOS build signed with a
 * free Apple ID (IOS_FREE_TEAM), passkeys are hidden (M39g). The
 * apps prove pernce.com with its associated-domain files
 * (web/site/.well-known/, mobile/README.md, "Backups"). The web is
 * passkeys.web.ts. */

const major = Number.parseInt(String(Platform.Version), 10);

export const passkeysSupported: boolean = (() => {
  try {
    if (Platform.OS === "ios") return !iosFreeTeam && major >= 18 && Passkeys.isSupported();
    if (Platform.OS === "android") return major >= 34 && Passkeys.isSupported();
  } catch {
    // No native module (a build made before it was added).
  }
  return false;
})();

/** True where a passkey can protect backups. Async to match the web. */
export const passkeysAvailable = async (): Promise<boolean> => passkeysSupported;

const b64 = (s: string | undefined | null) => (s ? fromBase64Url(s) : null);

const driver: PasskeyDriver = {
  async create({ rpId, challenge, userId, salt }) {
    let res;
    try {
      res = await Passkeys.create({
        rp: { id: rpId, name: "Pernce" },
        user: { id: toBase64Url(userId), ...passkeyUser },
        challenge: toBase64Url(challenge),
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
        attestation: "none",
        extensions: { prf: { eval: { first: toBase64Url(salt) } } },
      });
    } catch (e) {
      throw passkeyFailure(e);
    }
    if (!res) throw passkeyFailure({ name: "NotAllowedError" });
    const prf = res.clientExtensionResults?.prf;
    return { credentialId: fromBase64Url(res.rawId), prf: b64(prf?.results?.first), prfEnabled: typeof prf?.enabled === "boolean" ? prf.enabled : null };
  },
  async get({ rpId, challenge, credentialId, salt }) {
    let res;
    try {
      res = await Passkeys.get({
        rpId,
        challenge: toBase64Url(challenge),
        userVerification: "required",
        ...(credentialId ? { allowCredentials: [{ type: "public-key", id: toBase64Url(credentialId) }] } : {}),
        extensions: { prf: { eval: { first: toBase64Url(salt) } } },
      });
    } catch (e) {
      throw passkeyFailure(e);
    }
    if (!res) throw passkeyFailure({ name: "NotAllowedError" });
    return { credentialId: fromBase64Url(res.rawId), prf: b64(res.clientExtensionResults?.prf?.results?.first) };
  },
};

const random = (n: number) => ExpoCrypto.getRandomBytes(n);

export const addPasskey = () => addBackupPasskey(driver, passkeyRpId(Constants.expoConfig?.extra?.passkeyRpId), random);

export const unlockPasskey = (credentialId: Uint8Array, prfSalt: Uint8Array) => unlockBackupPasskey(driver, passkeyRpId(Constants.expoConfig?.extra?.passkeyRpId), random, credentialId, prfSalt);
