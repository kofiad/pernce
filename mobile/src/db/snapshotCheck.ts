// SPDX-License-Identifier: AGPL-3.0-only
import { sqliteImage } from "./legacyPool";

/** Web only (client.web.ts): deciding whether a database image is safe to
 * open or save. No expo imports, so it's tested in Node. */

/** The saved database is damaged. It's left exactly as it is: the app
 * doesn't open, and so never saves over it, until the owner chooses to
 * start fresh, which keeps it under another key (webStore.ts). */
export class DamagedDatabaseError extends Error {
  constructor() {
    super("The saved database is damaged.");
    this.name = "DamagedDatabaseError";
  }
}

/** The saved database couldn't be checked, which says nothing about whether
 * it's damaged. It's left as it is, and not opened. */
export class UncheckedDatabaseError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "UncheckedDatabaseError";
  }
}

/** The browser's storage, or SQLite itself, didn't open. Not for a saved
 * database that opened and then failed (a migration, say): another window
 * or browser wouldn't help there, and would look like the data is gone. */
export class StorageUnavailableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "StorageUnavailableError";
  }
}

/** The browser has private file storage (OPFS) but wouldn't open it: a
 * private window, or a passing failure. They look the same from here, so an
 * old database may or may not be in it (startup.ts). */
export class OpfsUnavailableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "OpfsUnavailableError";
  }
}

/** The part of expo-sqlite's database this uses. */
export type CheckedDatabase = {
  getFirstAsync<T>(source: string): Promise<T | null>;
  closeAsync(): Promise<void>;
};

/** Whether `bytes` is a whole, undamaged database: as long as its header
 * says (a cut-short save isn't), and passing SQLite's own check on a
 * separate copy. Failing to open the copy, or to run the check (the worker
 * didn't start, storage is held by another window, memory ran out), says
 * nothing about the bytes, so that throws instead. */
export async function isUndamaged(
  bytes: Uint8Array,
  open: (bytes: Uint8Array) => Promise<CheckedDatabase>,
): Promise<boolean> {
  if (!sqliteImage(bytes)) return false;
  const copy = await open(bytes);
  try {
    return await passesQuickCheck(copy);
  } finally {
    await copy.closeAsync().catch(() => {});
  }
}

/** Whether a checked database was never set up (no profile), so nothing is
 * lost by replacing it. One that can't be asked counts as used. */
export async function isUnused(bytes: Uint8Array, open: (bytes: Uint8Array) => Promise<CheckedDatabase>): Promise<boolean> {
  try {
    const copy = await open(bytes);
    try {
      return (await copy.getFirstAsync<{ n: number }>("select count(*) as n from profile where deleted = 0"))?.n === 0;
    } finally {
      await copy.closeAsync().catch(() => {});
    }
  } catch {
    return false;
  }
}

/** What SQLite says when it's the file that's wrong: SQLITE_CORRUPT (11),
 * SQLITE_NOTADB (26), or a header it can't read. expo-sqlite's worker
 * passes errors on as messages only, so match those. */
const DAMAGE = /\bError code (?:11|26):|malformed|not a database|unsupported file format/i;

async function passesQuickCheck(database: CheckedDatabase): Promise<boolean> {
  let row: { quick_check: string } | null;
  try {
    row = await database.getFirstAsync<{ quick_check: string }>("PRAGMA quick_check");
  } catch (e) {
    if (DAMAGE.test(e instanceof Error ? e.message : String(e))) return false;
    throw e;
  }
  if (!row) throw new Error("The database check gave no result.");
  return row.quick_check === "ok";
}
