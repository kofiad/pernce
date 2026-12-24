// SPDX-License-Identifier: AGPL-3.0-only
import Constants from "expo-constants";
import * as ExpoCrypto from "expo-crypto";
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { fromBase64, toBase64 } from "@pernce/core";
import { notifyChange, subscribeChanges } from "../data/changes";
import { getMeta, setMeta } from "../data/meta";
import { languageFor } from "../data/preferences";
import { db } from "../db/client";
import { MESSAGES, translateError, type Messages } from "../i18n";
import { boxKeyFromSecret, newBoxKey, openFrom, setRandomSource } from "../sync/keys";
import { hasOutbox } from "../sync/outbox";
import { clearV1SyncState, getServer } from "../sync/state";
import { SyncV2Api } from "../sync/v2/api";
import type { AdminKey, DeviceKeys, V2Context, V2SecretStore } from "../sync/v2/context";
import { rawSecretStore } from "../sync/v2/rawDeviceKeys";
import { webCryptoKeysSupported, webCryptoSecretStore } from "./webDeviceKeys";
import { runSyncV2, type V2SyncResult } from "../sync/v2/engine";
import { getCursor, getV2Account, getV2State, getV2Status, setScheduledStartOverAt, setV2State } from "../sync/v2/store";
import { loadBundle } from "../sync/v2/trust";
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

/** Where raw device keys live: the keychain on phones (readable after the
 * first unlock, so the background task can sign; never moved by a backup),
 * `localStorage` for browsers without WebCrypto Ed25519/X25519. */
const secureStoreIo = {
  load: () => SecureStore.getItemAsync(DEVICE_KEY, DEVICE_OPTIONS),
  save: async (json: string | null) => {
    if (json) await SecureStore.setItemAsync(DEVICE_KEY, json, DEVICE_OPTIONS);
    else await SecureStore.deleteItemAsync(DEVICE_KEY, DEVICE_OPTIONS);
  },
};
const localStorageIo = {
  load: async () => localStorage.getItem(DEVICE_KEY),
  save: async (json: string | null) => (json ? localStorage.setItem(DEVICE_KEY, json) : localStorage.removeItem(DEVICE_KEY)),
};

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
      authenticationPrompt: MESSAGES[languageFor()].sync.protectPrompt,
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
        authenticationPrompt: translateError(reason, MESSAGES[languageFor()]),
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
const webAdmin = (getDevice: () => Promise<DeviceKeys | null>): AdminKey => ({
  silent: true,
  async create(boxPub) {
    return boxPub;
  },
  async open(sealed, aad) {
    const d = await getDevice();
    return d ? d.open(sealed, aad) : null;
  },
  async clear() {},
});

/** Phones: raw keys in the keychain. The web: non-extractable WebCrypto
 * keys in IndexedDB (webDeviceKeys.ts), or raw keys in `localStorage` where
 * the browser lacks WebCrypto Ed25519/X25519, or where this browser already
 * keeps them there (so it isn't unlinked by an update). */
let chosen: Promise<V2SecretStore> | null = null;
function store(): Promise<V2SecretStore> {
  chosen ??= (async () => {
    if (Platform.OS !== "web") return rawSecretStore(secureStoreIo, phoneAdmin);
    const admin = webAdmin(() => secrets.getDevice());
    if (localStorage.getItem(DEVICE_KEY) === null && (await webCryptoKeysSupported())) return webCryptoSecretStore(() => admin);
    return rawSecretStore(localStorageIo, admin);
  })();
  return chosen;
}

const secrets: V2SecretStore = {
  getDevice: async () => (await store()).getDevice(),
  newDevice: async () => (await store()).newDevice(),
  clearDevice: async () => (await store()).clearDevice(),
  admin: Platform.OS === "web" ? webAdmin(() => secrets.getDevice()) : phoneAdmin,
};

/** Browser tabs share one device identity; they take turns signing (Web
 * Locks), so two tabs can't race on the auth timestamp. */
function signLock(): (<T>(fn: () => Promise<T>) => Promise<T>) | undefined {
  if (Platform.OS !== "web" || typeof navigator === "undefined" || !navigator.locks) return undefined;
  return (fn) => navigator.locks.request("pernce-sync-sign", fn);
}

/** "Chrome on Mac", "Safari on iPhone", or the phone's own name. */
function deviceName(): string {
  const t = MESSAGES[languageFor()].sync;
  if (Platform.OS !== "web") return Constants.deviceName ?? (Platform.OS === "ios" ? "iPhone" : t.androidPhone);
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : t.browser;
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Mac OS X/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : t.theWeb;
  return t.browserOn(browser, os);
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
      const d = await secrets.getDevice();
      return d ? { deviceId: d.deviceId, sign: (m) => d.sign(m) } : null;
    },
    onEnded: (reason) => {
      setV2State(db, reason === "device_removed" ? "removed" : "account_reset");
      notifyChange();
    },
    onState: (state) => {
      // A start over scheduled on the account (D6): surface it so a linked
      // device can cancel it before its delay elapses.
      setScheduledStartOverAt(db, state.startOverAt ?? null);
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
/** Devices wake each other with silent push now (#32), and this device
 * syncs on open, on foreground and after an edit, so the foreground poll is
 * only a fallback for when push doesn't arrive: a steady 60 s. On the web,
 * which has no push, this is the only cross-device cadence, and it runs
 * only while the page is visible (the poll checks AppState below, which
 * react-native-web drives from the page's visibility). */
const FALLBACK_POLL_MS = 60_000;

/** Sync on start, on returning to the app, shortly after local writes, and
 * on a 60 s fallback timer while the app is open (a silent push covers the
 * cross-device case; #32). Mounted once at the root (SyncRuntime). */
export function useSyncTriggers(state: string) {
  useEffect(() => {
    if (state !== "on" && state !== "keys_expired") return;
    let stopped = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        await requestSync({ foreground: true });
      } catch (e) {
        console.warn("Couldn't start a sync", e);
      }
    };
    const schedule = () => {
      clearTimeout(poll);
      poll = setTimeout(async () => {
        if (AppState.currentState === "active") await run();
        if (!stopped) schedule();
      }, FALLBACK_POLL_MS);
    };
    const wake = () => {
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
export function timeAgo(iso: string | null, t: Messages, now = Date.now()) {
  if (!iso) return t.sync.never;
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 60) return t.sync.justNow;
  if (s < 3600) return t.sync.minutesAgo(Math.floor(s / 60));
  if (s < 86400) return t.sync.hoursAgo(Math.floor(s / 3600));
  return new Date(iso).toLocaleDateString(t.locale);
}

/** What an encrypted backup needs from sync (lib/encryptedBackups.ts): the
 * account's recovery values, so the same key opens both, and where this
 * device's sync stands. Null while not linked. */
export async function syncBackupSource(): Promise<{ values: { recoveryPub: Uint8Array; recoveryAuth: Uint8Array }; syncMeta: string } | null> {
  const account = getV2Account(db);
  const device = await secrets.getDevice();
  if (!account || !device || getV2State(db) !== "on") return null;
  const bundle = await loadBundle(syncV2, device);
  return {
    values: { recoveryPub: bundle.recoveryPub, recoveryAuth: bundle.recoveryAuth },
    syncMeta: JSON.stringify({ accountId: account.accountId, cursor: getCursor(db) }),
  };
}
