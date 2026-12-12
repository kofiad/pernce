// SPDX-License-Identifier: AGPL-3.0-only
import type { DB } from "../../data/db";
import type { SyncV2Api } from "./api";

/** This device's own keys (docs/sync-v2-plan.md 4.1). The private halves
 * never leave the platform: on the web they are non-extractable WebCrypto
 * keys in IndexedDB, so this is an interface of operations rather than key
 * bytes. Phones (and browsers without WebCrypto Ed25519/X25519) use raw
 * keys behind the same interface (rawDeviceKeys.ts). src/sync stays free of
 * React Native, Expo and DOM imports: the app injects these. */
export type DeviceKeys = {
  deviceId: string;
  /** Ed25519: authenticates to the server, signs head reports */
  signPub: Uint8Array;
  /** X25519: receives the data part of envelopes */
  boxPub: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
  /** Opens something sealed to boxPub (keys.ts sealTo); null if it doesn't. */
  open(sealed: Uint8Array, aad: Uint8Array): Promise<Uint8Array | null>;
  /** The bundle at rest: sealed under a key that also never leaves. */
  sealAtRest(plaintext: Uint8Array): Promise<Uint8Array>;
  openAtRest(sealed: Uint8Array): Promise<Uint8Array | null>;
};

/** A device identity made but not kept yet (a link in progress). */
export type NewDevice = DeviceKeys & { save(): Promise<void> };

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
  getDevice(): Promise<DeviceKeys | null>;
  /** Makes a new identity; it is kept only once `save()` is called. */
  newDevice(): Promise<NewDevice>;
  clearDevice(): Promise<void>;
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
