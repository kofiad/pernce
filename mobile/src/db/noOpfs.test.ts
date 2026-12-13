// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { loadWasm } from "./wasm-test-utils";

// patches/expo-sqlite/AccessHandlePoolVFS.ts, against the wasm the web app
// ships: expo-sqlite's worker starts without OPFS (#80).

const PATCH = join(__dirname, "../../patches/expo-sqlite/AccessHandlePoolVFS.ts");
const READWRITE_CREATE = 6;

const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const setStorage = (storage: unknown) => Object.defineProperty(globalThis, "navigator", { configurable: true, value: { storage } });
const warn = console.warn;

beforeEach(() => {
  console.warn = () => {};
});
afterEach(() => {
  console.warn = warn;
  if (before) Object.defineProperty(globalThis, "navigator", before);
});

async function create() {
  const patch: any = await import(PATCH);
  const w = await loadWasm();
  return { w, vfs: await patch.AccessHandlePoolVFS.create("expo-sqlite", w.module) };
}

const missing: [string, unknown][] = [
  ["WebKit without OPFS", { getDirectory: () => Promise.reject(new DOMException("The operation failed for an unknown transient reason (e.g. out of memory).", "UnknownError")) }],
  ["a browser that refuses it", { getDirectory: () => Promise.reject(new DOMException("The operation is insecure.", "SecurityError")) }],
  ["no navigator.storage", undefined],
];
for (const [name, storage] of missing) {
  test(`${name}: in-memory databases work, ones by name don't open`, async () => {
    setStorage(storage);
    const { w, vfs } = await create();
    // As the worker does: the pool is SQLite's default storage.
    w.sqlite3.vfs_register(vfs, true);
    const db = await w.open();
    await w.sqlite3.exec(db, "create table t (v text); insert into t values ('kept')");
    const copy = await w.load(w.save(db).slice());
    assert.equal(await w.first(copy, "select v from t"), "kept");
    await assert.rejects(async () => w.sqlite3.open_v2("named.db", READWRITE_CREATE, "expo-sqlite"));
  });
}

for (const name of ["InvalidStateError", "NoModificationAllowedError"]) {
  test(`storage held by another window still stops the start (${name})`, async () => {
    const held = { kind: "file", createSyncAccessHandle: () => Promise.reject(new DOMException("held", name)) };
    const dir = {
      getDirectoryHandle: async () => dir,
      async *[Symbol.asyncIterator]() {
        yield ["pool-file", held];
      },
    };
    setStorage({ getDirectory: async () => dir });
    await assert.rejects(create(), { name });
  });
}
