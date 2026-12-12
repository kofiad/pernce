// SPDX-License-Identifier: AGPL-3.0-only
// Test-only: expo-sqlite's own WebAssembly SQLite in Node, through the same
// patched API the web worker gets (patches/expo-sqlite/sqlite-api.ts).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { CheckedDatabase } from "./snapshotCheck";

const WA_SQLITE = join(__dirname, "../../node_modules/expo-sqlite/web/wa-sqlite");
const OPEN_READWRITE_CREATE = 6;

export async function loadWasm() {
  const load = (path: string): Promise<any> => import(path);
  const factory = createRequire(__filename)(join(WA_SQLITE, "wa-sqlite.js"));
  const patched = await load(join(__dirname, "../../patches/expo-sqlite/sqlite-api.ts"));
  const { MemoryVFS } = await load(join(WA_SQLITE, "MemoryVFS.js"));
  // Its loader fetches the wasm, and Node's fetch has no file: URLs.
  const wasm = "data:application/wasm;base64," + readFileSync(join(WA_SQLITE, "wa-sqlite.wasm")).toString("base64");
  const module = await factory({ locateFile: () => wasm });
  const sqlite3 = patched.Factory(module);
  sqlite3.vfs_register(await MemoryVFS.create("memfs", module), false);

  const open = (): Promise<number> => sqlite3.open_v2(":memory:", OPEN_READWRITE_CREATE, "memfs");
  const first = async (db: number, source: string): Promise<any> => {
    let value: unknown;
    await sqlite3.exec(db, source, (row: unknown[]) => {
      value ??= row[0];
    });
    return value;
  };
  return {
    module,
    sqlite3,
    open,
    first,
    expectedArgs: patched.DESERIALIZE_ARGS as number,
    async load(bytes: Uint8Array): Promise<number> {
      const db = await open();
      sqlite3.deserialize(db, "main", bytes);
      return db;
    },
    save: (db: number): Uint8Array => sqlite3.serialize(db, "main"),
    /** A copy as snapshotCheck.ts sees it. */
    async openChecked(bytes: Uint8Array): Promise<CheckedDatabase> {
      const db = await open();
      sqlite3.deserialize(db, "main", bytes);
      return {
        getFirstAsync: async <T>(source: string) => ({ quick_check: await first(db, source) }) as T,
        closeAsync: async () => void (await sqlite3.close(db)),
      };
    },
  };
}
