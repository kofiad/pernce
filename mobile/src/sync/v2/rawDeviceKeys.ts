// SPDX-License-Identifier: AGPL-3.0-only
import { fromBase64, toBase64, uuidFromRandom } from "@pernce/core";
import { boxKeyFromSecret, newBoxKey, newSignKey, openBundleAtRestBytes, openFrom, randomBytes, sealBundleAtRest, signEd25519, signKeyFromSeed } from "../keys";
import type { DeviceKeys, NewDevice, V2SecretStore, AdminKey } from "./context";

/** Raw device keys behind the DeviceKeys interface: phones (in the
 * keychain), tests, and browsers without WebCrypto Ed25519/X25519. */

export type StoredDevice = { deviceId: string; signSeed: string; boxSecret: string; bundleKey: string };

export function rawDeviceKeys(s: StoredDevice): DeviceKeys {
  const sign = signKeyFromSeed(fromBase64(s.signSeed));
  const box = boxKeyFromSecret(fromBase64(s.boxSecret));
  const bundleKey = fromBase64(s.bundleKey);
  return {
    deviceId: s.deviceId,
    signPub: sign.pub,
    boxPub: box.pub,
    sign: async (m) => signEd25519(sign.seed, m),
    open: async (sealed, aad) => openFrom(box, sealed, aad),
    sealAtRest: async (p) => sealBundleAtRest(bundleKey, p),
    openAtRest: async (sealed) => openBundleAtRestBytes(bundleKey, sealed),
  };
}

export function newStoredDevice(): StoredDevice {
  return {
    deviceId: uuidFromRandom(randomBytes(16)),
    signSeed: toBase64(newSignKey().seed),
    boxSecret: toBase64(newBoxKey().secret),
    bundleKey: toBase64(randomBytes(32)),
  };
}

/** A secret store over raw keys, given where to keep the JSON. */
export function rawSecretStore(io: { load(): Promise<string | null>; save(json: string | null): Promise<void> }, admin: AdminKey): V2SecretStore {
  let cache: DeviceKeys | null | undefined;
  return {
    admin,
    async getDevice() {
      if (cache !== undefined) return cache;
      const raw = await io.load();
      cache = raw ? rawDeviceKeys(JSON.parse(raw) as StoredDevice) : null;
      return cache;
    },
    async newDevice(): Promise<NewDevice> {
      const stored = newStoredDevice();
      const keys = rawDeviceKeys(stored);
      return {
        ...keys,
        save: async () => {
          await io.save(JSON.stringify(stored));
          cache = keys;
        },
      };
    },
    async clearDevice() {
      cache = null;
      await io.save(null);
    },
  };
}
