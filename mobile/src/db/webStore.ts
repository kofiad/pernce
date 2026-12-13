// SPDX-License-Identifier: AGPL-3.0-only
import {
  asSnapshot,
  DATABASE_PATH,
  isHotJournal,
  type LegacyCopy,
  OLD_IDB_NAME,
  OLD_SNAPSHOT_KEY,
  POOL_DIRECTORY,
  POOL_HEADER_SIZE,
  poolFilePath,
} from "./legacyPool";
import { OpfsUnavailableError } from "./snapshotCheck";

/** Web only (client.web.ts): where the in-memory database is saved between
 * visits, the one-tab-at-a-time lock, and the move from the old OPFS pool. */

const IDB_NAME = "pernce";
const IDB_STORE = "snapshots";
const SNAPSHOT_KEY = "pernce.db";
/** The old OPFS database, moved here until it has been checked. */
const LEGACY_KEY = "legacy-opfs";
/** Set while the app runs on a database that was started empty because OPFS
 * couldn't be opened: an old database may still be in there (startup.ts). */
const LEGACY_UNREAD_KEY = "legacy-unread";
/** Damaged copies set aside by "Start fresh": this, then when. */
const SET_ASIDE_PREFIX = "damaged-";
const TAB_LOCK = "pernce-db";

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let opened: Promise<IDBDatabase> | null = null;

/** The open connection. One that fails to open, or that the browser closes,
 * is forgotten, so the next call opens a new one. */
function connection(): Promise<IDBDatabase> {
  if (!opened) {
    const opening = idb();
    opened = opening;
    const forget = () => {
      if (opened === opening) opened = null;
    };
    opening.then((database) => {
      database.onclose = forget;
    }, forget);
  }
  return opened;
}

/** Runs `work` in one transaction and resolves with its result once the
 * transaction has committed: a request can succeed and the commit still
 * fail (a full disk), which undoes it. If `work` throws (put() does when a
 * value can't be copied), the transaction is aborted: otherwise whatever it
 * had already asked for would still commit. After any failure the connection is
 * dropped, because the browser may have lost it without saying so (Safari
 * does), and every later call on it would fail too. */
async function transact<T>(mode: IDBTransactionMode, work: (objects: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const opening = connection();
  const database = await opening;
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(IDB_STORE, mode);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("The browser didn’t save the change."));
      let request: IDBRequest<T>;
      try {
        request = work(transaction.objectStore(IDB_STORE));
      } catch (e) {
        reject(e);
        transaction.abort();
      }
    });
  } catch (e) {
    if (opened === opening) opened = null;
    database.close();
    throw e;
  }
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** The last saved copy of the database file, if any. */
export async function loadSnapshot(): Promise<Uint8Array | null> {
  return asSnapshot(await transact<unknown>("readonly", (objects) => objects.get(SNAPSHOT_KEY)));
}

/** The database under the app's old name, or null if there isn't one.
 * Opening it doesn't create it: the upgrade that would is aborted. */
function openOldName(): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OLD_IDB_NAME);
    req.onupgradeneeded = () => req.transaction?.abort(); // it didn't exist
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => (req.error?.name === "AbortError" ? resolve(null) : reject(req.error));
  });
}

/** The copy saved under the app's old name (before the rename to Pernce),
 * if any; null when that database doesn't exist or can't be read. It stays
 * as a safety copy until "Delete all data" (deleteOlderCopies). */
export async function loadOldNameSnapshot(): Promise<Uint8Array | null> {
  try {
    const database = await openOldName();
    if (!database) return null;
    try {
      if (!database.objectStoreNames.contains(IDB_STORE)) return null;
      const objects = database.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE);
      return asSnapshot(await done(objects.get(OLD_SNAPSHOT_KEY)));
    } finally {
      database.close();
    }
  } catch (e) {
    console.warn("Couldn't read the web database saved under the old name", e);
    return null;
  }
}

/** Replaces the saved copy; done once that has committed. An IndexedDB
 * write is all or nothing, so a crash keeps the previous copy rather than
 * half of this one. */
export async function saveSnapshot(bytes: Uint8Array): Promise<void> {
  await transact("readwrite", (objects) => objects.put(bytes, SNAPSHOT_KEY));
}

const setAsideKeys = () => IDBKeyRange.bound(SET_ASIDE_PREFIX, SET_ASIDE_PREFIX + "\uffff");

export async function loadStagedLegacy(): Promise<LegacyCopy | null> {
  return (await transact<LegacyCopy | undefined>("readonly", (objects) => objects.get(LEGACY_KEY))) ?? null;
}

/** Keeps the OPFS database as it was found, apart from the saved copy. */
export async function stageLegacy(copy: LegacyCopy): Promise<void> {
  await transact("readwrite", (objects) => objects.put(copy, LEGACY_KEY));
}

export async function isLegacyUnread(): Promise<boolean> {
  return (await transact("readonly", (objects) => objects.count(LEGACY_UNREAD_KEY))) > 0;
}

export async function setLegacyUnread(unread: boolean): Promise<void> {
  if (unread) await transact("readwrite", (objects) => objects.put(true, LEGACY_UNREAD_KEY));
  else await transact("readwrite", (objects) => objects.delete(LEGACY_UNREAD_KEY));
}

/** Makes a checked older copy the saved one. */
export async function adoptSnapshot(bytes: Uint8Array): Promise<void> {
  await transact("readwrite", (objects) => {
    const saved = objects.put(bytes, SNAPSHOT_KEY);
    objects.delete(LEGACY_KEY);
    objects.delete(LEGACY_UNREAD_KEY);
    return saved;
  });
}

/** The copies a start chooses from (startup.ts), as files: the saved copy,
 * or without one the older copies. `suffix` is the rest of the file name. */
export async function savedCopies(): Promise<{ suffix: string; bytes: Uint8Array }[]> {
  const own = await loadSnapshot();
  if (own) return [{ suffix: ".db", bytes: own }];
  const old = await loadOldNameSnapshot();
  const legacy = await loadStagedLegacy();
  const files = old ? [{ suffix: ".db", bytes: old }] : [];
  if (legacy) {
    const name = old ? "-older.db" : ".db";
    files.push({ suffix: name, bytes: legacy.database });
    for (const j of legacy.journals) files.push({ suffix: name + j.suffix, bytes: j.bytes });
  }
  return files;
}

/** Moves the copies the app couldn't start from, as they are, out of the
 * way, so the next start is empty. One transaction: a copy is never in
 * neither place. The one under the old name is copied, not moved. */
export async function setCopiesAside(now: Date = new Date()): Promise<void> {
  const old = (await loadSnapshot()) ? null : await loadOldNameSnapshot();
  const key = SET_ASIDE_PREFIX + now.toISOString();
  await transact("readwrite", (objects) => {
    if (old) objects.put(old, `${key}-old-name`);
    objects.delete(LEGACY_UNREAD_KEY);
    const move = (from: string, to: string) => {
      const read: IDBRequest<unknown> = objects.get(from);
      read.onsuccess = () => {
        if (read.result === undefined) return;
        objects.put(read.result, to);
        objects.delete(from);
      };
      return read;
    };
    move(LEGACY_KEY, `${key}-opfs`);
    return move(SNAPSHOT_KEY, key);
  });
}

/** Whether a damaged copy was set aside. Then a start with no saved copy
 * is meant to be empty, and must not bring back the older data that the
 * pre-rename and OPFS copies hold. */
export async function hasSetAside(): Promise<boolean> {
  return (await transact("readonly", (objects) => objects.count(setAsideKeys()))) > 0;
}

/** Empties the database under the app's old name. Emptied rather than
 * deleted: deleting waits for any other page that has it open. */
async function clearOldName(): Promise<void> {
  const database = await openOldName();
  if (!database) return;
  try {
    if (!database.objectStoreNames.contains(IDB_STORE)) return;
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(IDB_STORE, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("The browser didn’t save the change."));
      transaction.objectStore(IDB_STORE).clear();
    });
  } finally {
    database.close();
  }
}

/** Deletes every IndexedDB copy but the saved one: the one under the old
 * name, a staged OPFS copy, and those set aside. The old name goes first:
 * if that fails, the copies set aside still keep a start with no saved copy
 * from bringing it back (hasSetAside). */
export async function deleteOlderCopies(): Promise<void> {
  await clearOldName();
  await transact("readwrite", (objects) => {
    objects.delete(LEGACY_KEY);
    objects.delete(LEGACY_UNREAD_KEY);
    return objects.delete(setAsideKeys());
  });
}

/** Two tabs would each keep their own copy in memory and overwrite each
 * other's saves, so only one tab opens the database. Resolves once this tab
 * holds the lock (for as long as it's open). If another tab has it, this
 * throws, and the page reloads by itself when that tab closes. */
export async function lockThisTab(): Promise<void> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) return;
  const held = new Promise<never>(() => {});
  const got = await new Promise<boolean>((resolve, reject) => {
    locks
      .request(TAB_LOCK, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        return lock ? held : undefined;
      })
      .catch(reject);
  });
  if (got) return;
  void locks.request(TAB_LOCK, () => {
    location.reload();
    return held;
  });
  throw new Error("Pernce is open in another tab. Close that tab to use it here.");
}

/** The database from the old OPFS pool, as it is, read straight from the
 * pool files (no SQLite, so it can't deadlock), or null if there isn't one.
 * Throws OpfsUnavailableError if the browser won't open OPFS.
 * Call it before anything starts expo-sqlite's worker, which takes the pool
 * files' access handles. */
export async function readLegacyDatabase(): Promise<LegacyCopy | null> {
  const dir = await legacyDirectory();
  if (!dir) return null;
  const files = new Map<string, File>();
  for await (const handle of dir.values()) {
    if (handle.kind !== "file") continue;
    const file = await handle.getFile();
    const path = poolFilePath(new Uint8Array(await file.slice(0, POOL_HEADER_SIZE).arrayBuffer()));
    if (path) files.set(path, file);
  }
  const contents = async (path: string) => {
    const file = files.get(path);
    return file ? new Uint8Array(await file.slice(POOL_HEADER_SIZE).arrayBuffer()) : null;
  };
  const database = await contents(DATABASE_PATH);
  if (!database || database.length === 0) return null;
  const journals: LegacyCopy["journals"] = [];
  for (const suffix of ["-journal", "-wal"]) {
    const bytes = await contents(DATABASE_PATH + suffix);
    if (bytes && isHotJournal(bytes)) journals.push({ suffix, bytes });
  }
  return { database, journals };
}

/** Deletes the old pool once its database is saved elsewhere. expo-sqlite's
 * worker makes a new, empty one when it starts (where the browser has OPFS);
 * that one is never used. */
export async function removeLegacyDatabase(): Promise<void> {
  try {
    await (await navigator.storage.getDirectory()).removeEntry(POOL_DIRECTORY, { recursive: true });
  } catch (e) {
    // Most likely a tab of an older build still has it open.
    console.warn("Couldn't remove the old web database", e);
  }
}

async function legacyDirectory(): Promise<FileSystemDirectoryHandle | null> {
  // A browser without the API never had an old database in it.
  if (!navigator.storage?.getDirectory) return null;
  try {
    return await (await navigator.storage.getDirectory()).getDirectoryHandle(POOL_DIRECTORY);
  } catch (e) {
    if ((e as Error | null)?.name === "NotFoundError") return null;
    throw new OpfsUnavailableError(e);
  }
}
