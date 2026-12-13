// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { LegacyCopy } from "./legacyPool";
import { DamagedDatabaseError, OpfsUnavailableError, UncheckedDatabaseError } from "./snapshotCheck";
import { chooseDatabase, type Copies } from "./startup";

function image(name: string) {
  const path = join(mkdtempSync(join(tmpdir(), "pernce-startup-")), "t.db");
  const db = new DatabaseSync(path);
  db.exec(`create table "${name}" (x)`);
  db.close();
  return new Uint8Array(readFileSync(path));
}
const OWN = image("own");
const OLD = image("old");
const OPFS: LegacyCopy = { database: image("opfs"), journals: [] };

/** What's stored, changed only through `log`ged calls. */
function setup(over: Partial<Copies> = {}, damaged: Uint8Array[] = []) {
  const log: string[] = [];
  const name = (b: Uint8Array) => (Buffer.compare(b, OWN) === 0 ? "own" : Buffer.compare(b, OLD) === 0 ? "old" : "opfs");
  const copies: Copies = {
    loadSnapshot: async () => null,
    hasSetAside: async () => false,
    loadOldNameSnapshot: async () => null,
    loadStagedLegacy: async () => null,
    readLegacyDatabase: async () => {
      log.push("read opfs");
      return null;
    },
    isLegacyUnread: async () => false,
    setLegacyUnread: async (unread) => void log.push(unread ? "remember opfs" : "forget opfs"),
    isUnused: async () => false,
    stageLegacy: async () => void log.push("stage"),
    removeLegacyDatabase: async () => void log.push("remove opfs"),
    adoptSnapshot: async (b) => void log.push(`adopt ${name(b)}`),
    isUndamaged: async (b) => {
      log.push(`check ${name(b)}`);
      return !damaged.some((d) => Buffer.compare(d, b) === 0);
    },
    ...over,
  };
  return { log, start: () => chooseDatabase(copies) };
}
const withOpfs = (log: () => string[]) => ({
  readLegacyDatabase: async () => {
    log().push("read opfs");
    return OPFS;
  },
});

test("nothing saved, or copies set aside: starts empty and writes nothing", async () => {
  const none = setup();
  assert.equal(await none.start(), null);
  assert.deepEqual(none.log, ["read opfs"]);
  const aside = setup({ hasSetAside: async () => true, loadOldNameSnapshot: async () => OLD });
  assert.equal(await aside.start(), null);
  assert.deepEqual(aside.log, []);
});

test("its own copy wins; a damaged one is never replaced by an older one", async () => {
  const older = { loadSnapshot: async () => OWN, loadOldNameSnapshot: async () => OLD };
  assert.equal(await setup(older).start(), OWN);
  const bad = setup(older, [OWN]);
  await assert.rejects(bad.start(), DamagedDatabaseError);
  assert.deepEqual(bad.log, ["check own"]);
});

test("the OPFS database is staged, then its original deleted, then checked, then adopted", async () => {
  const t: ReturnType<typeof setup> = setup(withOpfs(() => t.log));
  assert.deepEqual(await t.start(), OPFS.database);
  assert.deepEqual(t.log, ["read opfs", "stage", "remove opfs", "check opfs", "adopt opfs"]);

  const failed: ReturnType<typeof setup> = setup({
    ...withOpfs(() => failed.log),
    stageLegacy: async () => {
      throw new Error("QuotaExceededError");
    },
  });
  await assert.rejects(failed.start(), /QuotaExceeded/);
  assert.deepEqual(failed.log, ["read opfs"], "its original stays if it couldn't be staged");
});

test("a damaged or half-written OPFS database is kept, and the app doesn't start empty", async () => {
  const damaged = setup({ loadStagedLegacy: async () => OPFS }, [OPFS.database]);
  await assert.rejects(damaged.start(), DamagedDatabaseError);
  assert.deepEqual(damaged.log, ["check opfs"]);

  const hot = { ...OPFS, journals: [{ suffix: "-journal", bytes: new Uint8Array([1]) }] };
  const half: ReturnType<typeof setup> = setup({ readLegacyDatabase: async () => hot });
  await assert.rejects(half.start(), DamagedDatabaseError);
  assert.deepEqual(half.log, ["stage", "remove opfs"]);
});

test("a damaged copy under the old name: the OPFS one is used, else the app doesn't start empty", async () => {
  const both: ReturnType<typeof setup> = setup({ loadOldNameSnapshot: async () => OLD, ...withOpfs(() => both.log) }, [OLD]);
  assert.deepEqual(await both.start(), OPFS.database);
  assert.deepEqual(both.log, ["read opfs", "check old", "stage", "check opfs", "adopt opfs"], "OPFS is read before the worker starts");

  const alone = setup({ loadOldNameSnapshot: async () => OLD }, [OLD]);
  await assert.rejects(alone.start(), DamagedDatabaseError);
});

test("OPFS that can't be read matters only if the copy under the old name is no good", async () => {
  const locked = {
    loadOldNameSnapshot: async () => OLD,
    readLegacyDatabase: async () => {
      throw new Error("invalid state");
    },
  };
  assert.equal(await setup(locked).start(), OLD);
  await assert.rejects(setup(locked, [OLD]).start(), /invalid state/);
  await assert.rejects(setup({ ...locked, loadOldNameSnapshot: async () => null }).start(), /invalid state/);
});

const unavailable = async () => {
  throw new OpfsUnavailableError(new Error("unknown transient reason"));
};

test("a browser that won't open OPFS starts empty, and remembers to look again", async () => {
  const t = setup({ readLegacyDatabase: unavailable });
  assert.equal(await t.start(), null);
  assert.deepEqual(t.log, ["remember opfs"]);
  // With a copy under the old name it's that one's state that counts.
  assert.equal(await setup({ readLegacyDatabase: unavailable, loadOldNameSnapshot: async () => OLD }).start(), OLD);
  await assert.rejects(setup({ readLegacyDatabase: unavailable, loadOldNameSnapshot: async () => OLD }, [OLD]).start(), DamagedDatabaseError);
});

test("an old database that turns up later is used only if the app wasn't set up since", async () => {
  const later = { loadSnapshot: async () => OWN, isLegacyUnread: async () => true };
  const unused: ReturnType<typeof setup> = setup({ ...later, ...withOpfs(() => unused.log), isUnused: async () => true });
  assert.deepEqual(await unused.start(), OPFS.database);
  assert.deepEqual(unused.log, ["read opfs", "stage", "remove opfs", "check own", "check opfs", "adopt opfs"]);

  const used: ReturnType<typeof setup> = setup({ ...later, ...withOpfs(() => used.log) });
  assert.equal(await used.start(), OWN);
  assert.deepEqual(used.log, ["read opfs", "stage", "remove opfs", "check own", "forget opfs"], "kept staged, never over newer data");

  const cutShort = setup({ ...later, loadStagedLegacy: async () => OPFS, isUnused: async () => true });
  assert.deepEqual(await cutShort.start(), OPFS.database);

  const damaged = setup({ ...later, loadStagedLegacy: async () => OPFS, isUnused: async () => true }, [OPFS.database]);
  assert.equal(await damaged.start(), OWN);
});

test("looking again never stops the start, and ends once OPFS turns out empty", async () => {
  const later = { loadSnapshot: async () => OWN, isLegacyUnread: async () => true };
  const still = setup({ ...later, readLegacyDatabase: unavailable });
  assert.equal(await still.start(), OWN);
  assert.deepEqual(still.log, ["check own"], "the next start looks again");
  const none = setup(later);
  assert.equal(await none.start(), OWN);
  assert.deepEqual(none.log, ["read opfs", "forget opfs", "check own"]);
});

test("a check that fails is tried once more, and is never taken for damage", async () => {
  for (const copies of [{ loadSnapshot: async () => OWN }, { loadOldNameSnapshot: async () => OLD }, { loadStagedLegacy: async () => OPFS }]) {
    for (const failures of [1, 2]) {
      let calls = 0;
      const t = setup({
        ...copies,
        isUndamaged: async () => {
          if (++calls <= failures) throw new Error("out of memory");
          return true;
        },
      });
      if (failures === 1) assert.ok(await t.start());
      else {
        await assert.rejects(t.start(), (e) => e instanceof UncheckedDatabaseError && e.message === "out of memory");
        assert.ok(!t.log.some((l) => l.startsWith("adopt")));
      }
    }
  }
});
