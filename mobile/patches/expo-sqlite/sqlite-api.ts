// @ts-nocheck: wraps expo-sqlite's untyped wa-sqlite JavaScript.
// Swapped in by metro.config.js for expo-sqlite 58's (as of 58.0.19)
// web/wa-sqlite/sqlite-api.js. Everything is the original except
// `deserialize`.
//
// sqlite3_deserialize takes two 64-bit sizes. The WebAssembly build takes
// each as two 32-bit halves, so the function has 8 arguments, but
// expo-sqlite passes 6. SQLite then reads a database of `size * 2^32 + size`
// bytes in a 3-byte buffer, with no flags: it never grows the buffer, so a
// write past the loaded size lands in other memory ("Out of bounds memory
// access"), and serialize() keeps returning the size it was loaded with, so
// a grown database is saved cut short ("database disk image is malformed").
// Tested against the real wasm in src/db/deserialize.test.ts. Delete this
// file and the metro.config.js override once expo-sqlite passes all 8.
import * as original from '../../node_modules/expo-sqlite/web/wa-sqlite/sqlite-api';

export * from '../../node_modules/expo-sqlite/web/wa-sqlite/sqlite-api';

/** What sqlite3_deserialize takes in this build (the test checks it). */
export const DESERIALIZE_ARGS = 8;

export function Factory(Module) {
  const sqlite3 = original.Factory(Module);
  const deserialize = Module.cwrap('sqlite3_deserialize', 'number', [
    'number', // db
    'string', // schema
    'number', // data
    'number', // database size, low and high halves
    'number',
    'number', // buffer size, low and high halves
    'number',
    'number', // flags
  ]);
  sqlite3.deserialize = function (db, schema, data) {
    const size = data.byteLength;
    const ptr = Module._sqlite3_malloc(size);
    if (!ptr) throw new original.SQLiteError('out of memory', original.SQLITE_NOMEM);
    // After the malloc, which can replace HEAPU8 by growing the memory.
    Module.HEAPU8.set(data, ptr);
    const flags = original.SQLITE_DESERIALIZE_RESIZEABLE | original.SQLITE_DESERIALIZE_FREEONCLOSE;
    // SQLite owns the buffer from here, and frees it if this fails.
    const rc = deserialize(db, schema, ptr, size, 0, size, 0, flags);
    if (rc !== original.SQLITE_OK) throw new original.SQLiteError("Couldn't load the database", rc);
    return rc;
  };
  return sqlite3;
}
