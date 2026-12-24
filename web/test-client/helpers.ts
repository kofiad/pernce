// SPDX-License-Identifier: AGPL-3.0-only
/** Test devices for the sync v2 client tests: the real client (mobile/src/
 * sync/v2) over the test server, each with its own in-memory database. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createTestDb } from "../../mobile/src/data/test-utils";
import { setupProfile } from "../../mobile/src/data/profile";
import { listAccounts } from "../../mobile/src/data/accounts";
import type { DB } from "../../mobile/src/data/db";
import { newBoxKey, openFrom, setRandomSource, type BoxKey } from "../../mobile/src/sync/keys";
import { SyncV2Api } from "../../mobile/src/sync/v2/api";
import type { AdminKey, DeviceKeys, V2Context, V2SecretStore } from "../../mobile/src/sync/v2/context";
import { rawSecretStore } from "../../mobile/src/sync/v2/rawDeviceKeys";
import { webCryptoSecretStore } from "../../mobile/src/lib/webDeviceKeys";
import { runSyncV2 } from "../../mobile/src/sync/v2/engine";
import { setScheduledStartOverAt } from "../../mobile/src/sync/v2/store";
import type { TestApp } from "../test/helpers";

setRandomSource((n) => webcrypto.getRandomValues(new Uint8Array(n)));
/** A phone's admin key: a separate X25519 key; `declined` stands in for the
 * user cancelling the OS unlock. The web's is its box key, opened without
 * asking. */
function phoneAdmin(): AdminKey & { declined: boolean; prompts: number } {
  let key: BoxKey | null = null;
  return {
    silent: false,
    declined: false,
    prompts: 0,
    async create() {
      key = newBoxKey();
      return key.pub;
    },
    async open(sealed, aad) {
      this.prompts++;
      if (this.declined || !key) return null;
      return openFrom(key, sealed, aad);
    },
    async clear() {
      key = null;
    },
  };
}

export function webAdmin(getDevice: () => Promise<DeviceKeys | null>): AdminKey {
  return {
    silent: true,
    async create(boxPub) {
      return boxPub;
    },
    async open(sealed, aad) {
      const d = await getDevice();
      return d ? d.open(sealed, aad) : null;
    },
    async clear() {},
  };
}

/** A minimal in-memory IndexedDB, enough for webDeviceKeys.ts: one database
 * name per test device, so web devices use the real non-extractable
 * WebCrypto key store (Node has Ed25519 and X25519, not IndexedDB). Like
 * Safari's, it reads a record holding an X25519 key back as null. */
function installFakeIndexedDb() {
  const dbs = new Map<string, Map<string, unknown>>();
  let current = "default";
  let keepsX25519 = false;
  const hasX25519 = (v: unknown) => Object.values(v ?? {}).some((x) => x instanceof CryptoKey && x.algorithm.name === "X25519");
  const request = <T>(fn: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void; error?: unknown } = {};
    queueMicrotask(() => {
      req.result = fn();
      req.onsuccess?.();
    });
    return req;
  };
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
    open() {
      const name = current;
      if (!dbs.has(name)) dbs.set(name, new Map());
      const data = dbs.get(name)!;
      const db = {
        createObjectStore() {},
        close() {},
        transaction() {
          const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
            objectStore: () => ({
              get: (k: string) => request(() => (keepsX25519 || !hasX25519(data.get(k)) ? data.get(k) : null)),
              put: (v: unknown, k: string) => request(() => void data.set(k, v)),
              delete: (k: string) => request(() => void data.delete(k)),
            }),
          };
          setTimeout(() => tx.oncomplete?.(), 0);
          return tx;
        },
      };
      return request(() => db);
    },
  };
  return {
    use: (name: string) => void (current = name),
    record: () => dbs.get(current)?.get("device") as Record<string, CryptoKey | Uint8Array>,
    /** As Chrome and Firefox do. */
    keepX25519: (keeps: boolean) => void (keepsX25519 = keeps),
  };
}
export const fakeIdb = installFakeIndexedDb();

export type Device = { name: string; ctx: V2Context; db: DB; admin: AdminKey };

/** `ip`: the address the server's rate limits (shared by the whole file) see. */
export async function device(t: TestApp, name: string, platform: "ios" | "android" | "web", ip?: string): Promise<Device> {
  const db = await createTestDb();
  setupProfile(db, { name, baseCurrency: "USD" });
  let secrets: V2SecretStore;
  if (platform === "web") {
    // Each web device gets its own key database; the store is selected per call.
    const store = webCryptoSecretStore((getDevice) => webAdmin(getDevice));
    const scoped = <T>(fn: () => Promise<T>) => {
      fakeIdb.use(name);
      return fn();
    };
    secrets = {
      admin: store.admin,
      getDevice: () => scoped(() => store.getDevice()),
      newDevice: async () => {
        const d = await scoped(() => store.newDevice());
        return { ...d, save: () => scoped(() => d.save()) };
      },
      clearDevice: () => scoped(() => store.clearDevice()),
    };
  } else {
    let json: string | null = null;
    secrets = rawSecretStore({ load: async () => json, save: async (j) => void (json = j) }, phoneAdmin());
  }
  const api: SyncV2Api = new SyncV2Api({
    baseUrl: () => "https://sync.test",
    signer: async () => {
      const d = await secrets.getDevice();
      return d ? { deviceId: d.deviceId, sign: (m) => d.sign(m) } : null;
    },
    fetch: ((url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (ip) headers.set("x-forwarded-for", ip);
      return t.app.request(url, { ...init, headers }, { SESSION_SECRET: "test-session-secret" });
    }) as typeof fetch,
    now: () => t.clock.now,
    // As the app wires it (src/lib/syncV2.ts): a scheduled start over (D6).
    onState: (state) => setScheduledStartOverAt(db, state.startOverAt ?? null),
  });
  const ctx: V2Context = { db, api, platform, deviceName: name, now: () => t.clock.now, secrets };
  return { name, ctx, db, admin: secrets.admin };
}

export const names = (d: Device) => listAccounts(d.db).map((a) => a.name).sort();
export async function sync(d: Device, foreground = true) {
  const r = await runSyncV2(d.ctx, { foreground });
  assert.ok(r.ok, `${d.name}: ${!r.ok ? r.error : ""}`);
  return r;
}
