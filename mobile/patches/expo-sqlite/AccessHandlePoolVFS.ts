// @ts-nocheck: wraps expo-sqlite's untyped wa-sqlite JavaScript.
// Swapped in by metro.config.js for expo-sqlite 58's (as of 58.0.19)
// web/wa-sqlite/AccessHandlePoolVFS.js. Everything is the original except
// what happens when `create` fails.
//
// expo-sqlite's worker sets up its OPFS storage before anything else, even
// for a `:memory:` database, and doesn't start if that fails. Some browsers
// have no OPFS, private windows among them. Pernce keeps its database in
// memory (src/db/client.web.ts), so it doesn't need OPFS: here the worker
// carries on with a storage that holds no files. In-memory databases work,
// and opening one by name fails, as it should.
//
// Tested in src/db/noOpfs.test.ts, and in a browser by
// web/tests/e2e-sync/storage.spec.ts. Delete this file and its line in
// metro.config.js once expo-sqlite starts without OPFS by itself.
import { AccessHandlePoolVFS as Original } from '../../node_modules/expo-sqlite/web/wa-sqlite/AccessHandlePoolVFS';

/** OPFS is there, but another page has its files open: an older build that
 * the tab lock doesn't cover. That still stops the start, so the two don't
 * run side by side (inUseElsewhere() in client.web.ts has the message). */
const heldElsewhere = (error) => error?.name === 'InvalidStateError' || error?.name === 'NoModificationAllowedError';

/** The worker only uses `create`. */
export const AccessHandlePoolVFS = {
  async create(name, module) {
    try {
      return await Original.create(name, module);
    } catch (error) {
      if (heldElsewhere(error)) throw error;
      console.warn('No OPFS in this browser; SQLite runs in memory only.', error);
      return new Original(name, module);
    }
  },
};
