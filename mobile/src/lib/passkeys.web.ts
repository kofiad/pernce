// SPDX-License-Identifier: AGPL-3.0-only
import Constants from "expo-constants";
import { addBackupPasskey, passkeyFailure, passkeyRpId, passkeyUser, unlockBackupPasskey, type PasskeyDriver } from "./passkeysShared";

/** Passkeys in the browser (#37): WebAuthn with the PRF extension, called
 * directly (react-native-passkeys' web side drops `prf.enabled` when a
 * browser doesn't evaluate PRF at creation, which most don't). Offered only
 * where the browser says it supports PRF (getClientCapabilities); anywhere
 * else passkeys are hidden (M39g). The store app on pernce.com/app is in the
 * relying party's own domain; the personal app on pernce.vercel.app is
 * allowed by pernce.com's /.well-known/webauthn (related origins). */

type Caps = Record<string, boolean>;
type PKC = { getClientCapabilities?: () => Promise<Caps> };

const pkc = (): PKC | null => (typeof window !== "undefined" && "PublicKeyCredential" in window ? (window.PublicKeyCredential as unknown as PKC) : null);

export const passkeysSupported: boolean = pkc() !== null && typeof navigator !== "undefined" && !!navigator.credentials;

let available: Promise<boolean> | null = null;

/** True where a passkey can protect backups: WebAuthn, and the browser
 * reports the PRF extension. A browser that can't say is treated as no. */
export function passkeysAvailable(): Promise<boolean> {
  return (available ??= (async () => {
    const p = pkc();
    if (!passkeysSupported || !p?.getClientCapabilities) return false;
    try {
      return (await p.getClientCapabilities())["extension:prf"] === true;
    } catch {
      return false;
    }
  })());
}

const buf = (b: Uint8Array) => b.slice().buffer;

type PrfOutput = { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } };

function prfOf(cred: PublicKeyCredential): PrfOutput | undefined {
  return (cred.getClientExtensionResults() as { prf?: PrfOutput }).prf;
}

function bytes(v: ArrayBuffer | ArrayBufferView | undefined): Uint8Array | null {
  if (!v) return null;
  return v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

const driver: PasskeyDriver = {
  async create({ rpId, challenge, userId, salt }) {
    let cred: PublicKeyCredential | null;
    try {
      cred = (await navigator.credentials.create({
        publicKey: {
          rp: { id: rpId, name: "Pernce" },
          user: { id: buf(userId), ...passkeyUser },
          challenge: buf(challenge),
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
          attestation: "none",
          extensions: { prf: { eval: { first: buf(salt) } } } as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null;
    } catch (e) {
      throw passkeyFailure(e);
    }
    if (!cred) throw passkeyFailure({ name: "NotAllowedError" });
    const prf = prfOf(cred);
    return { credentialId: new Uint8Array(cred.rawId), prf: bytes(prf?.results?.first), prfEnabled: typeof prf?.enabled === "boolean" ? prf.enabled : null };
  },
  async get({ rpId, challenge, credentialId, salt }) {
    let cred: PublicKeyCredential | null;
    try {
      cred = (await navigator.credentials.get({
        publicKey: {
          rpId,
          challenge: buf(challenge),
          userVerification: "required",
          ...(credentialId ? { allowCredentials: [{ type: "public-key" as const, id: buf(credentialId) }] } : {}),
          extensions: { prf: { eval: { first: buf(salt) } } } as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null;
    } catch (e) {
      throw passkeyFailure(e);
    }
    if (!cred) throw passkeyFailure({ name: "NotAllowedError" });
    return { credentialId: new Uint8Array(cred.rawId), prf: bytes(prfOf(cred)?.results?.first) };
  },
};

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const rpId = () => passkeyRpId(Constants.expoConfig?.extra?.passkeyRpId, window.location.hostname);

export const addPasskey = () => addBackupPasskey(driver, rpId(), random);

export const unlockPasskey = (credentialId: Uint8Array, prfSalt: Uint8Array) => unlockBackupPasskey(driver, rpId(), random, credentialId, prfSalt);
