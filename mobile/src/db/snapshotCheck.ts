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

/** The part of expo-sqlite's database this uses. */
export type CheckedDatabase = {
  getFirstAsync<T>(source: string): Promise<T | null>;
  closeAsync(): Promise<void>;
};

/** Whether `bytes` is a whole, undamaged database: as long as its header
 * says (a cut-short save isn't), and passing SQLite's own check on a
 * separate copy. Failing to open the copy at all (the worker didn't start,
 * storage is held by another window) says nothing about the bytes, so that
 * throws instead. */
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

export async function passesQuickCheck(database: Pick<CheckedDatabase, "getFirstAsync">): Promise<boolean> {
  try {
    const row = await database.getFirstAsync<{ quick_check: string }>("PRAGMA quick_check");
    return row?.quick_check === "ok";
  } catch {
    return false;
  }
}
