// SPDX-License-Identifier: AGPL-3.0-only
import { legacyImage, type LegacyCopy } from "./legacyPool";
import { DamagedDatabaseError, OpfsUnavailableError, UncheckedDatabaseError } from "./snapshotCheck";

/** Web only (client.web.ts): which saved copy the app starts from. No expo
 * imports, so it's tested in Node. The copies are in webStore.ts. */
export type Copies = {
  /** This build's own saved copy. */
  loadSnapshot(): Promise<Uint8Array | null>;
  hasSetAside(): Promise<boolean>;
  /** The copy saved under the app's old name. */
  loadOldNameSnapshot(): Promise<Uint8Array | null>;
  /** The OPFS database, once stageLegacy() has moved it to IndexedDB. */
  loadStagedLegacy(): Promise<LegacyCopy | null>;
  /** Throws OpfsUnavailableError if the browser won't open OPFS. */
  readLegacyDatabase(): Promise<LegacyCopy | null>;
  /** Whether the own copy was started empty without having seen into OPFS. */
  isLegacyUnread(): Promise<boolean>;
  setLegacyUnread(unread: boolean): Promise<void>;
  stageLegacy(copy: LegacyCopy): Promise<void>;
  removeLegacyDatabase(): Promise<void>;
  /** Makes an older copy this build's own. */
  adoptSnapshot(image: Uint8Array): Promise<void>;
  /** Starts SQLite's worker. Throws if the image couldn't be checked. */
  isUndamaged(image: Uint8Array): Promise<boolean>;
  /** Whether a checked image was never set up. */
  isUnused(image: Uint8Array): Promise<boolean>;
};

/** The database to open, or null to start empty. In order: this build's
 * own copy, the one under the old name, the old OPFS database. An older
 * copy becomes the own one only once it has passed its check, and its
 * original is deleted only once it's saved somewhere else. If there are
 * copies but none can be used, this throws rather than start empty: an
 * empty database would be saved as the own copy, and hide them for good.
 *
 * A browser that won't open OPFS is the one case that can't be told apart
 * from having no copies (a private window looks the same), and the app has
 * to open there. So it starts empty but remembers, and later starts look
 * again: an old database found then is used if the own copy was never set
 * up, and otherwise kept staged, never put over newer data. */
export async function chooseDatabase(c: Copies): Promise<Uint8Array | null> {
  const undamaged = async (image: Uint8Array) => {
    try {
      return await c.isUndamaged(image);
    } catch {
      // Maybe a fluke; once more.
    }
    try {
      return await c.isUndamaged(image);
    } catch (e) {
      throw new UncheckedDatabaseError(e);
    }
  };

  const own = await c.loadSnapshot();
  if (own) {
    // Before the first check, as below.
    const late = (await c.isLegacyUnread()) ? await readLate(c) : null;
    if (!(await undamaged(own))) throw new DamagedDatabaseError();
    if (!late) return own;
    const image = legacyImage(late);
    if (image && (await c.isUnused(own)) && (await undamaged(image))) {
      await c.adoptSnapshot(image);
      return image;
    }
    console.warn("An old web database was found, but it's damaged or this one is in use. It's kept as it is.");
    await c.setLegacyUnread(false);
    return own;
  }
  // After "Start fresh", don't go back to the older copies.
  if (await c.hasSetAside()) return null;

  const old = await c.loadOldNameSnapshot();
  // Read before the first check: it starts the worker, which holds the
  // pool's files open from then on.
  let legacy = await c.loadStagedLegacy();
  let staged = legacy !== null;
  let unreadable: { error: unknown } | null = null;
  let unavailable = false;
  if (!legacy) {
    try {
      legacy = await c.readLegacyDatabase();
    } catch (error) {
      // Only matters if the copy under the old name can't be used.
      if (error instanceof OpfsUnavailableError) unavailable = true;
      else if (!old) throw error;
      else unreadable = { error };
    }
  }
  if (legacy && !staged && !old) {
    await c.stageLegacy(legacy);
    staged = true;
    await c.removeLegacyDatabase();
  }

  if (old) {
    if (await undamaged(old)) {
      await c.adoptSnapshot(old);
      return old;
    }
    console.warn("The web database saved under the old name is damaged.");
    if (unreadable) throw unreadable.error;
    if (legacy && !staged) await c.stageLegacy(legacy);
  }
  if (legacy) {
    const image = legacyImage(legacy);
    if (image && (await undamaged(image))) {
      await c.adoptSnapshot(image);
      return image;
    }
    console.warn("The old web database is damaged or has unfinished changes.");
  }
  if (old || legacy) throw new DamagedDatabaseError();
  if (unavailable) await c.setLegacyUnread(true);
  return null;
}

/** Looks into OPFS again after a start that couldn't. What's there is moved
 * to IndexedDB, so it isn't left to chance a second time; a start cut short
 * after that finds it there. Nothing here stops the start: the own copy is
 * there to open. */
async function readLate(c: Copies): Promise<LegacyCopy | null> {
  try {
    const staged = await c.loadStagedLegacy();
    if (staged) return staged;
    const legacy = await c.readLegacyDatabase();
    if (!legacy) {
      await c.setLegacyUnread(false);
      return null;
    }
    await c.stageLegacy(legacy);
    await c.removeLegacyDatabase();
    return legacy;
  } catch (e) {
    console.warn("Couldn't look for an old web database; the next start tries again.", e);
    return null;
  }
}
