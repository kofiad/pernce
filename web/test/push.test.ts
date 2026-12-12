// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { expoPusher } from "../src/sync/push";

test("a push service that doesn't answer is given up on, without throwing", async () => {
  const real = globalThis.fetch;
  let signal: AbortSignal | undefined;
  globalThis.fetch = ((_url: string, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    // Never answers on its own: only the abort ends it.
    return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal?.reason)));
  }) as typeof fetch;
  // AbortSignal.timeout's timer doesn't hold Node's event loop open.
  const keepAlive = setTimeout(() => {}, 10_000);
  try {
    const started = Date.now();
    assert.deepEqual(await expoPusher({})(["ExponentPushToken[x]"]), { invalidTokens: [] });
    assert.ok(signal, "the request carries an abort signal");
    assert.ok(Date.now() - started < 5000);
  } finally {
    clearTimeout(keepAlive);
    globalThis.fetch = real;
  }
});
