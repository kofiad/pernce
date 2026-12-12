// SPDX-License-Identifier: AGPL-3.0-only
import { BUNDLE_AT_REST_AAD, concatBytes, sealToKey, uuidFromRandom } from "@pernce/core";
import { openWithKey, randomBytes } from "../sync/keys";
import type { AdminKey, DeviceKeys, NewDevice, V2SecretStore } from "../sync/v2/context";

/** The web's device keys as non-extractable WebCrypto keys in IndexedDB
 * (docs/sync-v2-plan.md 4.1): Ed25519 to sign, X25519 to open what is
 * sealed to the device, AES-256-GCM for the bundle at rest. Copying the
 * browser profile's storage copies none of them; code running in the page
 * can still use them while it runs (4.9). */

const DB_NAME = "pernce-sync";
const STORE = "keys";
const KEY = "device";

type Stored = { deviceId: string; sign: CryptoKey; box: CryptoKey; bundle: CryptoKey; signPub: Uint8Array; boxPub: Uint8Array };

function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    };
  });
}

const subtle = () => globalThis.crypto.subtle;
/** WebCrypto takes ArrayBuffer-backed views; ours always are. */
const buf = (b: Uint8Array) => b as Uint8Array<ArrayBuffer>;

/** True if this browser can make non-extractable Ed25519 and X25519 keys. */
export async function webCryptoKeysSupported(): Promise<boolean> {
  try {
    if (typeof indexedDB === "undefined") return false;
    await subtle().generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    await subtle().generateKey({ name: "X25519" }, false, ["deriveBits"]);
    return true;
  } catch {
    return false;
  }
}

function keysOf(w: Stored): DeviceKeys {
  return {
    deviceId: w.deviceId,
    signPub: w.signPub,
    boxPub: w.boxPub,
    async sign(m) {
      return new Uint8Array(await subtle().sign({ name: "Ed25519" }, w.sign, buf(m)));
    },
    async open(sealed, aad) {
      // keys.ts sealTo: E || nonce || XChaCha20-Poly1305, key from X25519 + HKDF.
      if (sealed.length < 32 + 24 + 16) return null;
      try {
        const e = sealed.subarray(0, 32);
        const pub = await subtle().importKey("raw", buf(e), { name: "X25519" }, false, []);
        const ss = new Uint8Array(await subtle().deriveBits({ name: "X25519", public: pub }, w.box, 256));
        if (ss.every((b) => b === 0)) return null;
        return openWithKey(sealToKey(ss, e, w.boxPub), sealed.subarray(32), aad);
      } catch {
        return null;
      }
    },
    async sealAtRest(p) {
      const iv = randomBytes(12);
      const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(BUNDLE_AT_REST_AAD) }, w.bundle, buf(p)));
      return concatBytes(iv, ct);
    },
    async openAtRest(sealed) {
      if (sealed.length < 12 + 16) return null;
      try {
        return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(sealed.subarray(0, 12)), additionalData: buf(BUNDLE_AT_REST_AAD) }, w.bundle, buf(sealed.subarray(12))));
      } catch {
        return null;
      }
    },
  };
}

export function webCryptoSecretStore(admin: (getDevice: () => Promise<DeviceKeys | null>) => AdminKey): V2SecretStore {
  let cache: DeviceKeys | null | undefined;
  const getDevice = async () => {
    if (cache !== undefined) return cache;
    const w = await idb<Stored | undefined>("readonly", (s) => s.get(KEY));
    cache = w ? keysOf(w) : null;
    return cache;
  };
  return {
    admin: admin(getDevice),
    getDevice,
    async newDevice(): Promise<NewDevice> {
      const sign = (await subtle().generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
      const box = (await subtle().generateKey({ name: "X25519" }, false, ["deriveBits"])) as CryptoKeyPair;
      const bundle = await subtle().generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const w: Stored = {
        deviceId: uuidFromRandom(randomBytes(16)),
        sign: sign.privateKey,
        box: box.privateKey,
        bundle,
        signPub: new Uint8Array(await subtle().exportKey("raw", sign.publicKey)),
        boxPub: new Uint8Array(await subtle().exportKey("raw", box.publicKey)),
      };
      const keys = keysOf(w);
      return {
        ...keys,
        save: async () => {
          await idb("readwrite", (s) => s.put(w, KEY));
          cache = keys;
        },
      };
    },
    async clearDevice() {
      cache = null;
      await idb("readwrite", (s) => s.delete(KEY));
    },
  };
}
