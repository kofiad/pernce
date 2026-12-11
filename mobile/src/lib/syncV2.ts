import Constants from "expo-constants";
import * as ExpoCrypto from "expo-crypto";
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { fromBase64, toBase64 } from "@pernce/core";
import { notifyChange, subscribeChanges } from "../data/changes";
import { getMeta, setMeta } from "../data/meta";
import { db } from "../db/client";
import { boxKeyFromSecret, newBoxKey, openFrom, setRandomSource, signEd25519 } from "../sync/keys";
import { hasOutbox } from "../sync/outbox";
import { clearV1SyncState, getServer } from "../sync/state";
import { SyncV2Api } from "../sync/v2/api";
import type { AdminKey, DeviceSecrets, V2Context, V2SecretStore } from "../sync/v2/context";
import { runSyncV2, type V2SyncResult } from "../sync/v2/engine";
import { getV2Account, getV2State, getV2Status, setV2State } from "../sync/v2/store";
import { SYNC_URL } from "./syncFeature";

/** The app's sync v2 wiring (docs/sync-v2-plan.md 4.1, 6): where the
 * device's keys live, the admin key behind the phone's unlock, the API
 * client, and when to sync. The sync logic is in src/sync/v2 (no React
 * Native imports, tested against the real server). */

// Random bytes from the platform (expo-crypto: the OS generator on phones,
// crypto.getRandomValues on the web).
setRandomSource((n) => ExpoCrypto.getRandomBytes(n));

/** Sync v1's keychain items (the password version), deleted once. */
const V1_SECRETS = ["pernce.sync.session", "pernce.sync.dataKey", "pernce.sync.wrapKey", "perance.sync.session", "perance.sync.dataKey", "perance.sync.wrapKey"];

/** Once, on the first launch after the upgrade: forgets sync v1's account
 * and keys and queues every local row for the v2 account this device will
 * link to (docs/sync-v2-plan.md section 8). Never throws. */
export async function upgradeFromV1(): Promise<void> {
  try {
    if (!clearV1SyncState(db)) return;
    if (Platform.OS === "web") V1_SECRETS.forEach((k) => localStorage.removeItem(k));
    else await Promise.all(V1_SECRETS.map((k) => SecureStore.deleteItemAsync(k).catch(() => {})));
    notifyChange();
  } catch {
    // Tried again next launch.
  }
}

export const DEFAULT_SYNC_SERVER = SYNC_URL ?? "";

const DEVICE_KEY = "pernce.sync2.device";
const ADMIN_KEY = "pernce.sync2.admin";
/** Meta flags the screens read (M34c). */
export const ADMIN_UNPROTECTED = "v2_admin_unprotected";
export const ADMIN_LOST = "v2_admin_lost";
const ROTATION_DUE = "v2_rotation_due";

// Readable after the first unlock, so the background task can sign; never
// moved to another device by a backup.
const DEVICE_OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

type StoredDevice = { deviceId: string; signSeed: string; boxSecret: string; bundleKey: string };
const encodeDevice = (d: DeviceSecrets): string =>
  JSON.stringify({ deviceId: d.deviceId, signSeed: toBase64(d.signSeed), boxSecret: toBase64(d.boxSecret), bundleKey: toBase64(d.bundleKey) } satisfies StoredDevice);
const decodeDevice = (s: string): DeviceSecrets => {
  const d = JSON.parse(s) as StoredDevice;
  return { deviceId: d.deviceId, signSeed: fromBase64(d.signSeed), boxSecret: fromBase64(d.boxSecret), bundleKey: fromBase64(d.bundleKey) };
};

/** The web keeps the device keys in this browser's storage. The plan's
 * non-extractable WebCrypto keys (4.1) aren't wired in yet: this is the
 * fallback it allows for browsers without WebCrypto X25519/Ed25519, used
 * everywhere for now (docs/sync-v2-plan.md, "As built (#29…)"). Anyone with
 * this browser profile can read them. */
let deviceCache: DeviceSecrets | null | undefined;

async function getDevice(): Promise<DeviceSecrets | null> {
  if (deviceCache !== undefined) return deviceCache;
  const raw = Platform.OS === "web" ? localStorage.getItem(DEVICE_KEY) : await SecureStore.getItemAsync(DEVICE_KEY, DEVICE_OPTIONS);
  deviceCache = raw ? decodeDevice(raw) : null;
  return deviceCache;
}

async function setDevice(d: DeviceSecrets | null) {
  deviceCache = d;
  if (Platform.OS === "web") {
    if (d) localStorage.setItem(DEVICE_KEY, encodeDevice(d));
    else localStorage.removeItem(DEVICE_KEY);
  } else if (d) await SecureStore.setItemAsync(DEVICE_KEY, encodeDevice(d), DEVICE_OPTIONS);
  else await SecureStore.deleteItemAsync(DEVICE_KEY, DEVICE_OPTIONS);
}

/** On phones, a separate X25519 key the OS releases only after Face ID,
 * fingerprint or the passcode (D10). A phone with no passcode can't make
 * such an item: the key is then stored like the others, and Linked devices
 * says so. */
const phoneAdmin: AdminKey = {
  silent: false,
  async create() {
    const key = newBoxKey();
    const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => LocalAuthentication.SecurityLevel.NONE);
    const protectedByUnlock = level !== LocalAuthentication.SecurityLevel.NONE;
    await SecureStore.setItemAsync(ADMIN_KEY, toBase64(key.secret), {
      keychainAccessible: protectedByUnlock ? SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY : SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      requireAuthentication: protectedByUnlock,
      authenticationPrompt: "Protect your sync with this phone's unlock",
    });
    setMeta(db, ADMIN_UNPROTECTED, protectedByUnlock ? null : "1");
    setMeta(db, ADMIN_LOST, null);
    return key.pub;
  },
  async open(sealed, aad, reason) {
    const unprotected = getMeta(db, ADMIN_UNPROTECTED) === "1";
    let raw: string | null;
    try {
      raw = await SecureStore.getItemAsync(ADMIN_KEY, {
        keychainAccessible: unprotected ? SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY : SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
        requireAuthentication: !unprotected,
        authenticationPrompt: reason,
      });
    } catch (e) {
      // Android invalidates the key when the fingerprints change.
      if (/invalidat|permanently/i.test(String(e))) {
        setMeta(db, ADMIN_LOST, "1");
        notifyChange();
      }
      return null;
    }
    if (!raw) return null;
    return openFrom(boxKeyFromSecret(fromBase64(raw)), sealed, aad);
  },
  async clear() {
    await SecureStore.deleteItemAsync(ADMIN_KEY).catch(() => {});
  },
};

/** The web has no OS unlock to tie the account key to: its admin key is
 * its box key, and opening needs no prompt (D10). */
const webAdmin: AdminKey = {
  silent: true,
  async create(boxPub) {
    return boxPub;
  },
  async open(sealed, aad) {
    const d = await getDevice();
    return d ? openFrom(boxKeyFromSecret(d.boxSecret), sealed, aad) : null;
  },
  async clear() {},
};

const secrets: V2SecretStore = { getDevice, setDevice, admin: Platform.OS === "web" ? webAdmin : phoneAdmin };

/** Browser tabs share one device identity; they take turns signing (Web
 * Locks), so two tabs can't race on the auth timestamp. */
function signLock(): (<T>(fn: () => Promise<T>) => Promise<T>) | undefined {
  if (Platform.OS !== "web" || typeof navigator === "undefined" || !navigator.locks) return undefined;
  return (fn) => navigator.locks.request("pernce-sync-sign", fn);
}

/** "Chrome on Mac", "Safari on iPhone", or the phone's own name. */
function deviceName(): string {
  if (Platform.OS !== "web") return Constants.deviceName ?? (Platform.OS === "ios" ? "iPhone" : "Android phone");
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Mac OS X/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "the web";
  return `${browser} on ${os}`;
}

export const serverUrl = () => getV2Account(db)?.server || getServer(db) || DEFAULT_SYNC_SERVER || null;

export const syncV2: V2Context = {
  db,
  secrets,
  platform: Platform.OS === "web" ? "web" : Platform.OS === "ios" ? "ios" : "android",
  deviceName: deviceName(),
  api: new SyncV2Api({
    baseUrl: serverUrl,
    signer: async () => {
      const d = await getDevice();
      return d ? { deviceId: d.deviceId, sign: (m) => signEd25519(d.signSeed, m) } : null;
    },
    onEnded: (reason) => {
      setV2State(db, reason === "device_removed" ? "removed" : "account_reset");
      notifyChange();
    },
    lock: signLock(),
  }),
};

// ---- running syncs one at a time ----

let running: Promise<V2SyncResult> | null = null;
let again = false;

/** Syncs now, or right after the run in progress. Null while not linked.
 * `foreground`: the app is open (a web device may rotate keys then). */
export function requestSync(opts: { foreground?: boolean } = {}): Promise<V2SyncResult> | null {
  const state = getV2State(db);
  if (state !== "on" && state !== "keys_expired") return null;
  if (running) {
    again = true;
    return running;
  }
  const loop = async () => {
    let result: V2SyncResult;
    do {
      again = false;
      result = await runSyncV2(syncV2, { foreground: opts.foreground ?? true });
      if (result.ok) setMeta(db, ROTATION_DUE, result.rotation);
    } while (again && result.ok);
    return result;
  };
  running = loop().finally(() => {
    running = null;
  });
  return running;
}

/** Why the keys should be renewed now, from the last sync (M38). */
export const rotationDue = (): "needs_rotation" | "monthly" | null => getMeta(db, ROTATION_DUE) as "needs_rotation" | "monthly" | null;

const DEBOUNCE_MS = 1000;
/** Fast while something is happening, then a slow fallback poll: devices
 * wake each other with silent push later (#32). */
const pollDelay = (idleMs: number) => (idleMs < 2 * 60_000 ? 10_000 : 60_000);

/** Sync on start, on returning to the app, on a timer while it's open, and
 * shortly after local writes. Mounted once at the root (SyncRuntime). */
export function useSyncTriggers(state: string) {
  useEffect(() => {
    if (state !== "on" && state !== "keys_expired") return;
    let stopped = false;
    let lastActivity = Date.now();
    let poll: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const result = await requestSync({ foreground: true });
        if (result?.ok && result.pulled + result.pushed > 0) lastActivity = Date.now();
      } catch (e) {
        console.warn("Couldn't start a sync", e);
      }
    };
    const schedule = () => {
      clearTimeout(poll);
      poll = setTimeout(async () => {
        if (AppState.currentState === "active") await run();
        if (!stopped) schedule();
      }, pollDelay(Date.now() - lastActivity));
    };
    const wake = () => {
      lastActivity = Date.now();
      void run();
      schedule();
    };
    wake();
    const appState = AppState.addEventListener("change", (next) => {
      if (next === "active") wake();
    });
    if (Platform.OS === "web") {
      window.addEventListener("online", wake);
      window.addEventListener("focus", wake);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeChanges(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (getV2State(db) !== "on" || (!hasOutbox(db) && getV2Status(db).outbox === 0)) return;
        lastActivity = Date.now();
        void run();
      }, DEBOUNCE_MS);
    });
    return () => {
      stopped = true;
      appState.remove();
      clearTimeout(poll);
      if (Platform.OS === "web") {
        window.removeEventListener("online", wake);
        window.removeEventListener("focus", wake);
      }
      unsubscribe();
      clearTimeout(timer);
    };
  }, [state]);
}

/** "5 min ago" for the last sync time. */
export function timeAgo(iso: string | null, now = Date.now()) {
  if (!iso) return "never";
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}
