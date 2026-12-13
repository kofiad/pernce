// SPDX-License-Identifier: AGPL-3.0-only
import { BUNDLE_AT_REST_AAD, concatBytes, sealToKey, uuidFromRandom } from "@pernce/core";
import { openWithKey, randomBytes } from "../sync/keys";
import type { AdminKey, DeviceKeys, NewDevice, V2SecretStore } from "../sync/v2/context";

/** The web's device keys as non-extractable WebCrypto keys in IndexedDB
 * (docs/sync-v2-plan.md 4.1): Ed25519 to sign, X25519 to open what is
 * sealed to the device, AES-256-GCM for the bundle at rest. Copying the
 * browser profile's storage copies none of them; code running in the page
 * can still use them while it runs (4.9).
 *
 * Safari can't keep an X25519 key in IndexedDB: the save succeeds, and the
 * whole record then reads back as null. So that key is stored encrypted
 * under the AES key, which Safari does keep. */

const DB_NAME = "pernce-sync";
const STORE = "keys";
const KEY = "device";

type Keys = { deviceId: string; sign: CryptoKey; box: CryptoKey; bundle: CryptoKey; signPub: Uint8Array; boxPub: Uint8Array };
/** `box`: the PKCS#8 key sealed under `bundle` (IV, then ciphertext), or
 * the key itself in browsers linked before that. */
type Stored = Omit<Keys, "box"> & { box: CryptoKey | Uint8Array };

function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      // A request can succeed and the commit still fail, which undoes it.
      tx.oncomplete = () => {
        db.close();
        resolve(req.result as T);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error("The browser didn't save the change."));
      };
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

const BOX_AT_REST_AAD = new TextEncoder().encode("pernce-web-box-key-v1");

async function sealAes(key: CryptoKey, p: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(aad) }, key, buf(p)));
  return concatBytes(iv, ct);
}

async function openAes(key: CryptoKey, sealed: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(sealed.subarray(0, 12)), additionalData: buf(aad) }, key, buf(sealed.subarray(12))));
}

const importBox = (pkcs8: Uint8Array) => subtle().importKey("pkcs8", buf(pkcs8), { name: "X25519" }, false, ["deriveBits"]);

/** The saved keys, or null if there are none. */
async function load(): Promise<Keys | null> {
  const w = await idb<Stored | null | undefined>("readonly", (s) => s.get(KEY));
  if (!w) return null;
  if (!(w.box instanceof Uint8Array)) return { ...w, box: w.box };
  const pkcs8 = await openAes(w.bundle, w.box, BOX_AT_REST_AAD);
  const box = await importBox(pkcs8);
  pkcs8.fill(0);
  return { ...w, box };
}

function keysOf(w: Keys): DeviceKeys {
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
      return sealAes(w.bundle, p, BUNDLE_AT_REST_AAD);
    },
    async openAtRest(sealed) {
      if (sealed.length < 12 + 16) return null;
      try {
        return await openAes(w.bundle, sealed, BUNDLE_AT_REST_AAD);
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
    const w = await load();
    cache = w ? keysOf(w) : null;
    return cache;
  };
  return {
    admin: admin(getDevice),
    getDevice,
    async newDevice(): Promise<NewDevice> {
      const sign = (await subtle().generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
      // Extractable only here, to seal it for storage; `box` below isn't.
      const pair = (await subtle().generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
      const bundle = await subtle().generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const pkcs8 = new Uint8Array(await subtle().exportKey("pkcs8", pair.privateKey));
      const sealedBox = await sealAes(bundle, pkcs8, BOX_AT_REST_AAD);
      const box = await importBox(pkcs8);
      pkcs8.fill(0);
      const w: Keys = {
        deviceId: uuidFromRandom(randomBytes(16)),
        sign: sign.privateKey,
        box,
        bundle,
        signPub: new Uint8Array(await subtle().exportKey("raw", sign.publicKey)),
        boxPub: new Uint8Array(await subtle().exportKey("raw", pair.publicKey)),
      };
      const keys = keysOf(w);
      return {
        ...keys,
        save: async () => {
          const stored: Stored = { ...w, box: sealedBox };
          await idb("readwrite", (s) => s.put(stored, KEY));
          // Read them back: a browser may not keep what it said it saved.
          const back = await load().catch(() => null);
          if (back?.deviceId !== w.deviceId) throw new Error("This browser couldn't save its sync keys, so it can't be linked.");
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
