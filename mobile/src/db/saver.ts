// SPDX-License-Identifier: AGPL-3.0-only
/** Web only (client.web.ts): saving the in-memory database. No expo
 * imports, so it's tested in Node. */
export type SaverOptions = {
  /** total_changes() of the database in memory. */
  changes(): Promise<number>;
  serialize(): Promise<Uint8Array>;
  /** Throws if the image couldn't be checked (snapshotCheck.ts). */
  isUndamaged(image: Uint8Array): Promise<boolean>;
  /** Resolves only once the image is really saved. */
  store(image: Uint8Array): Promise<void>;
  stopped(): boolean;
  stop(): void;
  /** Whether store() keeps failing. Called after every store(). */
  failing(now: boolean): void;
};

/** One failure may be a fluke; a crashed SQLite fails every time. */
const MAX_FAILURES = 2;
/** store() failures in a row before it counts as failing. */
const MAX_STORE_FAILURES = 3;

/** Saves the database if anything changed since the last save (or always,
 * with `force`). One save at a time; a request during one runs after it.
 * Each image is checked before it replaces the last one. If it's damaged,
 * or SQLite fails MAX_FAILURES times in a row, so is the database in
 * memory, and saving stops for good (saveHealth.ts). A failed IndexedDB
 * write (say, a full disk) says nothing about the database, so it's just
 * tried again; after MAX_STORE_FAILURES in a row the owner is told. */
export function createSaver(o: SaverOptions): (force?: boolean) => Promise<void> {
  /** changes() when the database was last saved. */
  let saved = -1;
  /** How many times in a row SQLite itself has failed. */
  let failures = 0;
  let storeFailures = 0;
  let saving: Promise<void> | null = null;
  let again = false;

  /** The image to save, or null if there's nothing new or it can't be used. */
  async function nextImage(force: boolean) {
    try {
      // Read before serialising: a change in between is saved now and
      // counted next time, so it's saved twice rather than missed.
      const changes = await o.changes();
      const image = force || changes !== saved ? await o.serialize() : null;
      const undamaged = image === null || (await o.isUndamaged(image));
      failures = 0;
      if (undamaged) return image && { image, changes };
      console.error("The database in memory is damaged; keeping the last saved copy.");
      o.stop();
      return null;
    } catch (e) {
      if (++failures >= MAX_FAILURES) o.stop();
      throw e;
    }
  }

  return function save(force = false) {
    if (saving) {
      again = true;
      return saving;
    }
    saving = (async () => {
      if (o.stopped()) return;
      try {
        const next = await nextImage(force);
        if (!next) return;
        try {
          await o.store(next.image);
        } catch (e) {
          o.failing(++storeFailures >= MAX_STORE_FAILURES);
          throw e;
        }
        saved = next.changes;
        storeFailures = 0;
        o.failing(false);
      } catch (e) {
        console.error("Couldn't save the database", e);
      }
    })().finally(() => {
      saving = null;
      if (again) {
        again = false;
        void save();
      }
    });
    return saving;
  };
}
