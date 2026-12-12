// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { isUndamaged } from "./snapshotCheck";
import { loadWasm } from "./wasm-test-utils";

// patches/expo-sqlite/sqlite-api.ts, against the wasm the web app ships.

async function image(rows: number) {
  const w = await loadWasm();
  const db = await w.open();
  await w.sqlite3.exec(db, "create table t (id integer primary key, v text)");
  if (rows > 0) {
    await w.sqlite3.exec(
      db,
      `with recursive c(x) as (select 1 union all select x + 1 from c where x < ${rows}) insert into t select x, hex(randomblob(120)) from c`,
    );
  }
  return w.save(db).slice();
}

test("the wasm still takes the arguments the patch passes", async () => {
  // If this fails after an expo-sqlite upgrade, check whether the patch is
  // still needed, and its arguments, before changing the number.
  const w = await loadWasm();
  assert.equal(w.module._sqlite3_deserialize.length, w.expectedArgs);
});

for (const rows of [0, 400, 2000]) {
  test(`a loaded database (${rows} rows) grows, and every save reopens whole, over several reopens`, async () => {
    let bytes = await image(rows);
    const start = bytes.length;
    for (let reopen = 0; reopen < 3; reopen++) {
      const w = await loadWasm();
      const db = await w.load(bytes);
      for (let i = 0; i < 100; i++) {
        await w.sqlite3.exec(db, "insert into t (v) values (hex(randomblob(300)))");
        if (i % 25 === 0) assert.ok(await isUndamaged(w.save(db), w.openChecked));
      }
      // One big write, like a first sync's page.
      await w.sqlite3.exec(
        db,
        "begin; with recursive c(x) as (select 1 union all select x + 1 from c where x < 500) insert into t (v) select hex(randomblob(300)) from c; commit",
      );
      bytes = w.save(db).slice();
      assert.equal(await w.first(db, "pragma quick_check"), "ok");
    }
    const w = await loadWasm();
    const db = await w.load(bytes);
    assert.equal(await w.first(db, "pragma quick_check"), "ok");
    assert.equal(await w.first(db, "select count(*) from t"), rows + 3 * 600);
    assert.ok(bytes.length > start);
  });
}

test("a whole image is undamaged; cut-short, scrambled and foreign ones aren't", async () => {
  const w = await loadWasm();
  const bytes = await image(400);
  assert.equal(await isUndamaged(bytes, w.openChecked), true);
  assert.equal(await isUndamaged(bytes.slice(0, bytes.length - 4096), w.openChecked), false, "cut short");
  const scrambled = bytes.slice();
  scrambled.fill(0xff, 4096, 12288);
  assert.equal(await isUndamaged(scrambled, w.openChecked), false, "right size, damaged pages");
  assert.equal(await isUndamaged(new Uint8Array([1, 2, 3]), w.openChecked), false, "not a database");
});

test("failing to open a copy isn't damage: it throws, so nothing is replaced", async () => {
  const bytes = await image(10);
  await assert.rejects(
    isUndamaged(bytes, () => Promise.reject(new Error("The object is in an invalid state."))),
    /invalid state/,
  );
});

test("an error while checking isn't damage; SQLite's own errors about the file are", async () => {
  const bytes = await image(10);
  const failing = (message: string) => async () => ({
    getFirstAsync: () => Promise.reject(new Error(message)),
    closeAsync: async () => {},
  });
  for (const message of ["Error code 7: out of memory", "The database stopped responding. Reload the page.", "Error code 14: unable to open database file"]) {
    await assert.rejects(isUndamaged(bytes, failing(message)), { message });
  }
  for (const message of ["Error code 11: malformed database schema (t)", "Error code 26: file is not a database"]) {
    assert.equal(await isUndamaged(bytes, failing(message)), false, message);
  }

  // The wasm's own message for a file whose schema is garbage.
  const w = await loadWasm();
  const garbled = (await image(400)).slice();
  garbled.fill(0xff, 100, 4096);
  assert.equal(await isUndamaged(garbled, w.openChecked), false);
});
