import type { DB } from "../../data/db";
import type { SyncV2Api } from "./api";

/** The device's own secrets, in the platform keychain (expo-secure-store on
 * phones, non-extractable WebCrypto keys behind a module on the web, a Map
 * in tests). src/sync stays free of React Native, Expo and DOM imports:
 * the app injects these (docs/sync-v2-plan.md 6). */
export type DeviceSecrets = {
  deviceId: string;
  /** Ed25519 seed: authenticates to the server */
  signSeed: Uint8Array;
  /** X25519 secret: opens the data part of envelopes */
  boxSecret: Uint8Array;
  /** XChaCha20 key the bundle is sealed under at rest */
  bundleKey: Uint8Array;
};

/** The admin key, which opens the seed part of envelopes (the account
 * signing key). On phones its private half is released only by Face ID,
 * fingerprint or the passcode (D10); on the web it is the box key and opens
 * without asking. */
export type AdminKey = {
  /** Makes the key for a new device identity; returns its public half. On
   * the web, returns `boxPub`. */
  create(boxPub: Uint8Array): Promise<Uint8Array>;
  /** Opens something sealed to the admin key (keys.ts sealTo), asking the
   * OS for the unlock with `reason` where there is one. Null if it doesn't
   * open, or the user declined. */
  open(sealed: Uint8Array, aad: Uint8Array, reason: string): Promise<Uint8Array | null>;
  clear(): Promise<void>;
  /** True where opening needs no prompt (the web): such a device does the
   * automatic rotations (4.5). */
  readonly silent: boolean;
};

export type V2SecretStore = {
  getDevice(): Promise<DeviceSecrets | null>;
  setDevice(secrets: DeviceSecrets | null): Promise<void>;
  admin: AdminKey;
};

export type V2Context = {
  db: DB;
  api: SyncV2Api;
  secrets: V2SecretStore;
  platform: "ios" | "android" | "web";
  /** e.g. "Chrome on Mac", "Pixel 8"; normalized when signed */
  deviceName: string;
  now?: () => number;
};

export const nowOf = (ctx: V2Context) => (ctx.now ?? Date.now)();
