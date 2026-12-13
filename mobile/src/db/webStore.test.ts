// SPDX-License-Identifier: AGPL-3.0-only
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { OLD_IDB_NAME, OLD_SNAPSHOT_KEY } from "./legacyPool";
import {
  adoptSnapshot,
  deleteOlderCopies,
  hasSetAside,
  isLegacyUnread,
  loadOldNameSnapshot,
  loadSnapshot,
  loadStagedLegacy,
  readLegacyDatabase,
  savedCopies,
  saveSnapshot,
  setCopiesAside,
  setLegacyUnread,
  stageLegacy,
} from "./webStore";
import { OpfsUnavailableError } from "./snapshotCheck";

const STORE = "snapshots";

const names = async () => (await indexedDB.databases()).map((d) => d.name);

/** Creates the old-name database as the pre-rename web build did. */
function createOld(entries: Record<string, unknown>, withStore = true): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OLD_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (withStore) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      if (!withStore) {
        db.close();
        return resolve();
      }
      const tx = db.transaction(STORE, "readwrite");
      for (const [key, value] of Object.entries(entries)) tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(OLD_IDB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
});

test("no old-name database: null, and it isn't created", async () => {
  assert.equal(await loadOldNameSnapshot(), null);
  assert.ok(!(await names()).includes(OLD_IDB_NAME));
});

test("old-name database with a snapshot: returns it and leaves it in place", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  await createOld({ [OLD_SNAPSHOT_KEY]: bytes });
  assert.deepEqual(await loadOldNameSnapshot(), bytes);
  assert.ok((await names()).includes(OLD_IDB_NAME), "kept as a safety copy");
  assert.deepEqual(await loadOldNameSnapshot(), bytes, "reading doesn't consume it");
});

test("old-name database without the key, with an empty or foreign value, or without the store: null", async () => {
  await createOld({ other: new Uint8Array([9]) });
  assert.equal(await loadOldNameSnapshot(), null);
  await new Promise<void>((r) => (indexedDB.deleteDatabase(OLD_IDB_NAME).onsuccess = () => r()));
  await createOld({ [OLD_SNAPSHOT_KEY]: new Uint8Array(0) });
  assert.equal(await loadOldNameSnapshot(), null);
  await new Promise<void>((r) => (indexedDB.deleteDatabase(OLD_IDB_NAME).onsuccess = () => r()));
  await createOld({ [OLD_SNAPSHOT_KEY]: "not bytes" });
  assert.equal(await loadOldNameSnapshot(), null);
  await new Promise<void>((r) => (indexedDB.deleteDatabase(OLD_IDB_NAME).onsuccess = () => r()));
  await createOld({}, false);
  assert.equal(await loadOldNameSnapshot(), null);
});

test("start fresh: the saved copy is set aside unchanged, and survives later saves", async () => {
  const damaged = new Uint8Array([1, 2, 3]);
  await setCopiesAside();
  assert.equal(await hasSetAside(), false, "nothing saved, nothing to set aside");
  await saveSnapshot(damaged);
  await setCopiesAside(new Date("2026-11-28T20:00:00Z"));
  assert.equal(await loadSnapshot(), null);
  assert.equal(await hasSetAside(), true);

  await saveSnapshot(new Uint8Array([4]));
  const db = await new Promise<IDBDatabase>((resolve) => {
    const req = indexedDB.open("pernce");
    req.onsuccess = () => resolve(req.result);
  });
  const kept = await new Promise((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).get("damaged-2026-11-28T20:00:00.000Z");
    req.onsuccess = () => resolve(req.result);
  });
  db.close();
  assert.deepEqual(kept, damaged);

  await deleteOlderCopies();
  assert.equal(await hasSetAside(), false);
  assert.deepEqual(await loadSnapshot(), new Uint8Array([4]), "only the copies set aside are deleted");
});

test("start fresh with only older copies keeps each of them, and downloads offer each of them", async () => {
  const own = await loadSnapshot();
  assert.ok(own);
  assert.deepEqual(await savedCopies(), [{ suffix: ".db", bytes: own }], "its own copy is the only one offered");
  await setCopiesAside();
  await deleteOlderCopies();

  const old = new Uint8Array([7]);
  const legacy = { database: new Uint8Array([8]), journals: [{ suffix: "-journal", bytes: new Uint8Array([9]) }] };
  await createOld({ [OLD_SNAPSHOT_KEY]: old });
  await stageLegacy(legacy);
  assert.deepEqual(await savedCopies(), [
    { suffix: ".db", bytes: old },
    { suffix: "-older.db", bytes: legacy.database },
    { suffix: "-older.db-journal", bytes: legacy.journals[0].bytes },
  ]);
  await setCopiesAside();
  assert.equal(await hasSetAside(), true);
  assert.equal(await loadStagedLegacy(), null);
  assert.deepEqual(await loadOldNameSnapshot(), old);
  await deleteOlderCopies();
});

test("adopting an older copy saves it and clears the staged one", async () => {
  await stageLegacy({ database: new Uint8Array([1]), journals: [] });
  await adoptSnapshot(new Uint8Array([5]));
  assert.deepEqual(await loadSnapshot(), new Uint8Array([5]));
  assert.equal(await loadStagedLegacy(), null);
});

test("adopting a copy that can't be saved keeps the staged one, and the saved one", async () => {
  const legacy = { database: new Uint8Array([1]), journals: [] };
  await saveSnapshot(new Uint8Array([5]));
  await stageLegacy(legacy);
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = () => {
    throw new DOMException("out of memory", "DataCloneError");
  };
  try {
    await assert.rejects(adoptSnapshot(new Uint8Array([6])), { name: "DataCloneError" });
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  assert.deepEqual(await loadStagedLegacy(), legacy);
  assert.deepEqual(await loadSnapshot(), new Uint8Array([5]));
  await deleteOlderCopies();
});

test("a transaction whose work throws part way undoes what it had already asked for", async () => {
  const legacy = { database: new Uint8Array([1]), journals: [] };
  await stageLegacy(legacy);
  const remove = IDBObjectStore.prototype.delete;
  // deleteOlderCopies deletes the staged copy, then the ones set aside.
  let calls = 0;
  IDBObjectStore.prototype.delete = function (...args: Parameters<typeof remove>) {
    if (++calls === 2) throw new Error("second delete");
    return remove.apply(this, args);
  };
  try {
    await assert.rejects(deleteOlderCopies(), /second delete/);
  } finally {
    IDBObjectStore.prototype.delete = remove;
  }
  assert.deepEqual(await loadStagedLegacy(), legacy);
  await deleteOlderCopies();
  assert.equal(await loadStagedLegacy(), null);
});

test("deleting the older copies empties the old-name database, even while another page has it open", async () => {
  await deleteOlderCopies();
  assert.ok(!(await names()).includes(OLD_IDB_NAME), "it isn't created");
  await createOld({}, false);
  await deleteOlderCopies();
  await new Promise<void>((r) => (indexedDB.deleteDatabase(OLD_IDB_NAME).onsuccess = () => r()));

  await createOld({ [OLD_SNAPSHOT_KEY]: new Uint8Array([7]) });
  const other = await new Promise<IDBDatabase>((resolve) => {
    const req = indexedDB.open(OLD_IDB_NAME);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    await saveSnapshot(new Uint8Array([4]));
    await deleteOlderCopies();
    assert.equal(await loadOldNameSnapshot(), null);
    assert.deepEqual(await loadSnapshot(), new Uint8Array([4]), "the saved copy stays");
  } finally {
    other.close();
  }
});

test("if the old-name copy can't be deleted, the copies set aside stay, so it isn't brought back", async () => {
  await createOld({ [OLD_SNAPSHOT_KEY]: new Uint8Array([7]) });
  await saveSnapshot(new Uint8Array([4]));
  await setCopiesAside();
  const clear = IDBObjectStore.prototype.clear;
  IDBObjectStore.prototype.clear = () => {
    throw new Error("can't clear");
  };
  try {
    await assert.rejects(deleteOlderCopies(), /can't clear/);
  } finally {
    IDBObjectStore.prototype.clear = clear;
  }
  assert.equal(await hasSetAside(), true);
  await deleteOlderCopies();
  assert.equal(await hasSetAside(), false);
});

test("a save whose commit fails is an error, and the next one works", async () => {
  await saveSnapshot(new Uint8Array([1]));
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
    const request = put.apply(this, args);
    // The request succeeds, and then the commit doesn't (a full disk).
    request.addEventListener("success", () => this.transaction.abort());
    return request;
  };
  try {
    await assert.rejects(saveSnapshot(new Uint8Array([2])));
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  assert.deepEqual(await loadSnapshot(), new Uint8Array([1]));
  await saveSnapshot(new Uint8Array([3]));
  assert.deepEqual(await loadSnapshot(), new Uint8Array([3]));
});

test("a lost connection, or one that won't open, is replaced on the next try", async () => {
  const transaction = IDBDatabase.prototype.transaction;
  const lost = new WeakSet<IDBDatabase>();
  let first = true;
  IDBDatabase.prototype.transaction = function (...args: Parameters<typeof transaction>) {
    if (first) lost.add(this);
    first = false;
    if (lost.has(this)) throw new Error("Connection to Indexed Database server lost");
    return transaction.apply(this, args);
  };
  const open = indexedDB.open;
  try {
    await assert.rejects(saveSnapshot(new Uint8Array([4])), /lost/);
    indexedDB.open = () => {
      throw new Error("can't open");
    };
    await assert.rejects(saveSnapshot(new Uint8Array([4])), /can't open/);
    indexedDB.open = open;
    await saveSnapshot(new Uint8Array([4]));
  } finally {
    indexedDB.open = open;
    IDBDatabase.prototype.transaction = transaction;
  }
  assert.deepEqual(await loadSnapshot(), new Uint8Array([4]));
});

test("the note that OPFS wasn't read goes once it's settled, or with the data", async () => {
  for (const settle of [() => adoptSnapshot(new Uint8Array([5])), () => setCopiesAside(), () => deleteOlderCopies(), () => setLegacyUnread(false)]) {
    await setLegacyUnread(true);
    assert.equal(await isLegacyUnread(), true);
    await settle();
    assert.equal(await isLegacyUnread(), false);
  }
  await deleteOlderCopies();
});

test("OPFS that won't open isn't taken for one with no old database", async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const using = (storage: unknown) => Object.defineProperty(globalThis, "navigator", { configurable: true, value: { storage } });
  const fails = (name: string) => () => Promise.reject(new DOMException("no", name));
  try {
    using(undefined);
    assert.equal(await readLegacyDatabase(), null, "no such API");
    using({ getDirectory: async () => ({ getDirectoryHandle: fails("NotFoundError") }) });
    assert.equal(await readLegacyDatabase(), null, "no old pool");
    using({ getDirectory: fails("UnknownError") });
    await assert.rejects(readLegacyDatabase(), OpfsUnavailableError);
    using({ getDirectory: async () => ({ getDirectoryHandle: fails("UnknownError") }) });
    await assert.rejects(readLegacyDatabase(), OpfsUnavailableError);
  } finally {
    if (before) Object.defineProperty(globalThis, "navigator", before);
  }
});
