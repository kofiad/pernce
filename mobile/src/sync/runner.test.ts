import assert from "node:assert/strict";
import { test } from "node:test";
import type { SyncResult } from "./engine";
import { oneAtATime } from "./runner";

const ok: SyncResult = { ok: true, pulled: 0, pushed: 0, rejected: 0 };

test("a run that fails, even at once, doesn't stop later ones", async () => {
  let calls = 0;
  const request = oneAtATime(() => {
    calls++;
    if (calls === 1) throw new Error("thrown at once");
    if (calls === 2) return Promise.reject(new Error("rejected"));
    return Promise.resolve(ok);
  });
  await assert.rejects(request(), /thrown at once/);
  await assert.rejects(request(), /rejected/);
  assert.deepEqual(await request(), ok);
  assert.equal(calls, 3);
});

test("requests during a run share it, and it goes round once more", async () => {
  let calls = 0;
  let active = 0;
  const request = oneAtATime(async () => {
    calls++;
    assert.equal(++active, 1, "one at a time");
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return ok;
  });
  const first = request();
  assert.equal(request(), first);
  assert.equal(request(), first);
  await first;
  assert.equal(calls, 2);
  await request();
  assert.equal(calls, 3);
});
