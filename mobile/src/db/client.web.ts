// SPDX-License-Identifier: AGPL-3.0-only
import { drizzle } from "drizzle-orm/expo-sqlite/driver";
import { migrate } from "drizzle-orm/expo-sqlite/migrator";
import { randomUUID } from "expo-crypto";
import { deserializeDatabaseAsync, openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { subscribeChanges } from "../data/changes";
import type { DB } from "../data/db";
import { setUuidGenerator } from "../data/ids";
import { freeStatements } from "./freeStatements";
import { migrations } from "./migrations";
import { savingStopped, setSaveFailing, stopSaving } from "./saveHealth";
import * as schema from "./schema";
import { createSaver } from "./saver";
import { DamagedDatabaseError, isUndamaged, isUnused, StorageUnavailableError, UncheckedDatabaseError } from "./snapshotCheck";
import { chooseDatabase } from "./startup";
import * as store from "./webStore";

// The web's database (client.ts is the phones'). expo-sqlite runs SQLite in
// a worker, and each synchronous call spins the page's main thread until the
// worker answers. With the database in OPFS that deadlocks in Safari: the
// worker's OPFS writes wait on the main thread, which is spinning (README.md,
// "Web"). So SQLite keeps the database in memory, where nothing touches
// OPFS, and the whole file (a few hundred KB) is saved to IndexedDB shortly
// after each change, and loaded from there at start.

/** How long after a change the database is saved. A tab killed within this
 * window loses that change. */
const SAVE_DELAY_MS = 300;
/** Catches writes that don't notify (sync bookkeeping, for one). */
const SAVE_CHECK_MS = 2000;

setUuidGenerator(randomUUID);

let opened: DB | null = null;

/** The database, once prepareDatabase() has resolved (the root layout waits
 * for it before rendering anything). */
export const db: DB = new Proxy({} as DB, {
  get(_, key) {
    if (!opened) throw new Error("The database isn't open yet; await prepareDatabase() first.");
    const value = Reflect.get(opened, key, opened);
    return typeof value === "function" ? value.bind(opened) : value;
  },
});

let ready: Promise<void> | null = null;

/** Takes this tab's lock, loads the saved database (or the old OPFS one,
 * once) and applies bundled migrations, once per launch. */
export function prepareDatabase() {
  ready ??= openDatabase().catch((e: unknown) => {
    throw inUseElsewhere(e) ? new Error(IN_USE, { cause: e }) : e;
  });
  return ready;
}

const IN_USE =
  "Pernce’s storage is still open in another window or tab, maybe one running an older version. Quit the browser (on a Mac, ⌘Q) and open Pernce again.";

/** OPFS files (the old pool, which expo-sqlite's worker also opens) can be
 * held by a page this tab's lock doesn't cover: one still running a build
 * from before it, or a page that hung. The browser then refuses access
 * (Safari: "The object is in an invalid state."). The worker passes errors
 * on as messages only, so match those too. */
function inUseElsewhere(e: unknown) {
  const name = e instanceof Error ? e.name : "";
  const message = e instanceof Error ? e.message : String(e);
  return (
    name === "InvalidStateError" ||
    name === "NoModificationAllowedError" ||
    /invalid state|modifications are not allowed|can ?not be modified/i.test(message)
  );
}

const undamaged = (image: Uint8Array) => isUndamaged(image, deserializeDatabaseAsync);

/** The saved database, or an empty one, in memory. */
async function openSaved(): Promise<SQLiteDatabase> {
  const bytes = await chooseDatabase({ ...store, isUndamaged: undamaged, isUnused: (image) => isUnused(image, deserializeDatabaseAsync) });
  return bytes ? deserializeDatabaseAsync(bytes) : openDatabaseAsync(":memory:");
}

async function openDatabase() {
  await store.lockThisTab();
  const sqlite = await openSaved().catch((e: unknown) => {
    const explained = e instanceof DamagedDatabaseError || e instanceof UncheckedDatabaseError || inUseElsewhere(e);
    throw explained ? e : new StorageUnavailableError(e);
  });
  opened = drizzle(freeStatements(sqlite), { schema });
  await migrate(opened, migrations);
  const save = createSaver({
    changes: async () => (await sqlite.getFirstAsync<{ n: number }>("select total_changes() as n"))?.n ?? -1,
    serialize: () => sqlite.serializeAsync(),
    isUndamaged: undamaged,
    store: store.saveSnapshot,
    stopped: savingStopped,
    stop: stopSaving,
    failing: setSaveFailing,
  });
  await save(true);
  startSaving(save);
}

let saveFn: ((force?: boolean) => Promise<void>) | null = null;

/** Saves the database now, for a page about to navigate away on purpose
 * (Google's sign-in, lib/googleAuth.web.ts): the usual save comes a moment
 * after a change, and the browser may not wait for the one on pagehide. */
export async function saveNow(): Promise<void> {
  await saveFn?.();
}

function startSaving(save: () => Promise<void>) {
  saveFn = save;
  let timer: ReturnType<typeof setTimeout> | null = null;
  subscribeChanges(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void save();
    }, SAVE_DELAY_MS);
  });
  setInterval(() => void save(), SAVE_CHECK_MS);
  // Leaving the page: save now rather than after the delay. The browser may
  // not wait for it, so the delay stays short.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void save();
  });
  window.addEventListener("pagehide", () => void save());
}
