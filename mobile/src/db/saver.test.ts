// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSaver, type SaverOptions } from "./saver";

function setup(over: Partial<SaverOptions> = {}) {
  const s = { changes: 1, stopped: false, failing: false, stored: [] as number[] };
  const save = createSaver({
    changes: async () => s.changes,
    serialize: async () => new Uint8Array([s.changes]),
    isUndamaged: async () => true,
    store: async (image) => void s.stored.push(image[0]),
    stopped: () => s.stopped,
    stop: () => {
      s.stopped = true;
    },
    failing: (now) => {
      s.failing = now;
    },
    ...over,
  });
  return { s, save };
}

test("saves only changes, unless forced; a request during a save runs after it", async () => {
  const { s, save } = setup();
  await save();
  await save();
  assert.deepEqual(s.stored, [1]);
  await save(true);
  assert.deepEqual(s.stored, [1, 1]);
  s.changes = 2;
  const first = save();
  await Promise.resolve();
  await Promise.resolve();
  s.changes = 3;
  assert.equal(save(), first);
  await first;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.stored.at(-1), 3);
});

test("a damaged image is never stored, and saving stops at once", async () => {
  const { s, save } = setup({ isUndamaged: async () => false });
  await save();
  assert.deepEqual([s.stored, s.stopped], [[], true]);
});

test("one failed check is tried again; two in a row stop saving", async () => {
  let fail = true;
  const { s, save } = setup({
    isUndamaged: async () => {
      if (fail) throw new Error("out of memory");
      return true;
    },
  });
  await save();
  assert.equal(s.stopped, false);
  fail = false;
  await save();
  assert.deepEqual(s.stored, [1], "the failed save was still due");
  s.changes = 2;
  fail = true;
  await save();
  assert.equal(s.stopped, false, "the count starts again after a success");
  await save();
  assert.equal(s.stopped, true);
  fail = false;
  await save(true);
  assert.deepEqual(s.stored, [1], "it stays stopped");
});

test("a write that fails is tried again without a new change, and never stops saving", async () => {
  let fail = true;
  const stored: number[] = [];
  const { s, save } = setup({
    store: async (image) => {
      if (fail) throw new Error("QuotaExceededError");
      stored.push(image[0]);
    },
  });
  const reported: boolean[] = [];
  for (let i = 0; i < 5; i++) {
    await save();
    reported.push(s.failing);
  }
  assert.deepEqual(reported, [false, false, true, true, true], "reported from the third in a row");
  assert.equal(s.stopped, false);
  fail = false;
  await save();
  assert.deepEqual(stored, [1]);
  assert.equal(s.failing, false, "and cleared by the first that works");
  s.changes = 2;
  fail = true;
  await save();
  await save();
  assert.equal(s.failing, false, "the count starts again");
});
