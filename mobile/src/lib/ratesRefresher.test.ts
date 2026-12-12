// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { RETRY_MS, createRatesRefresher, msToNextLocalDay } from "./ratesRefresher";

function setup(opts: { stale?: boolean; fail?: boolean } = {}) {
  let clock = 1_000_000;
  let stale = opts.stale ?? true;
  let calls = 0;
  let release: () => void = () => {};
  let hold = false;
  const check = createRatesRefresher({
    now: () => clock,
    isStale: () => stale,
    refresh: async () => {
      calls++;
      if (hold) await new Promise<void>((r) => (release = r));
      if (opts.fail) throw new Error("offline");
      stale = false;
    },
  });
  return {
    check,
    calls: () => calls,
    advance: (ms: number) => (clock += ms),
    setStale: (v: boolean) => (stale = v),
    holdNext: () => (hold = true),
    release: () => {
      hold = false;
      release();
    },
  };
}

test("refresher: downloads only when stale", async () => {
  const fresh = setup({ stale: false });
  await fresh.check();
  assert.equal(fresh.calls(), 0);

  const s = setup();
  await s.check();
  assert.equal(s.calls(), 1);
  await s.check(); // fresh now
  assert.equal(s.calls(), 1);
});

test("refresher: one try at a time", async () => {
  const s = setup();
  s.holdNext();
  const first = s.check();
  await s.check({ force: true });
  assert.equal(s.calls(), 1);
  s.release();
  await first;
});

test("refresher: after a failure, waits RETRY_MS unless forced", async () => {
  const s = setup({ fail: true });
  await s.check();
  assert.equal(s.calls(), 1);
  s.advance(RETRY_MS - 1);
  await s.check(); // a focus soon after: no request
  assert.equal(s.calls(), 1);
  await s.check({ force: true }); // back online: tries at once
  assert.equal(s.calls(), 2);
  s.advance(RETRY_MS);
  await s.check();
  assert.equal(s.calls(), 3);
});

test("msToNextLocalDay", () => {
  assert.equal(msToNextLocalDay(new Date(2026, 10, 18, 23, 59, 30)), 30_000);
  assert.equal(msToNextLocalDay(new Date(2026, 10, 18, 0, 0)), 86_400_000);
});
