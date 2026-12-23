// SPDX-License-Identifier: AGPL-3.0-only
/** A ledger too large for an uncompressed handoff reaches a new device
 * (#87). Its own file, so it runs beside sync-v2.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { count } from "drizzle-orm";
import { createAccount } from "../../mobile/src/data/accounts";
import { createTransaction } from "../../mobile/src/data/transactions";
import { transactions } from "../../mobile/src/db/schema";
import * as acct from "../../mobile/src/sync/v2/account";
import { getDigest } from "../../mobile/src/sync/v2/digest";
import { syncHandoffs } from "../src/db/schema";
import { testApp } from "../test/helpers";
import { device, sync } from "./helpers";

test("30,000 transactions are handed to a new device", async () => {
  const COUNT = 30_000;
  const t = await testApp();
  t.ctx.config.quotaBytes = 64 * 1024 * 1024; // as in production
  const email = "large-ledger@example.com";
  const A = await device(t, "Large iPhone", "ios");
  const accountId = createAccount(A.db, { name: "Main", type: "cash", currency: "USD", color: "primary", openingBalance: 0 });
  createTransaction(A.db, { type: "expense", accountId, amount: 1250, currency: "USD", occurredAt: "2026-01-02", note: "Lunch 0" } as never);
  const [first] = A.db.select().from(transactions).all();
  for (let i = 1; i < COUNT; i++) A.db.insert(transactions).values({ ...first, id: crypto.randomUUID(), amount: 100 + i, note: `Lunch ${i}` }).run();
  await acct.startCreateAccount(A.ctx, email);
  await acct.finishCreateAccount(A.ctx, email, t.lastCode(email));
  await sync(A);

  const B = await device(t, "Large Pixel", "android");
  const { qr, pending } = await acct.startLink(B.ctx);
  await acct.approveLink(A.ctx, await acct.readScannedRequest(A.ctx, qr));
  await acct.confirmJoin(B.ctx, (await acct.pollLink(B.ctx, pending))!);
  const [handoff] = await t.db.select().from(syncHandoffs);
  assert.ok(handoff.completedAt, "the approving phone sent the history");
  console.log(`handoff: ${(handoff.size / 1024 / 1024).toFixed(1)} MiB`);

  await sync(B); // imports it, and pushes its own profile
  assert.equal(B.db.select({ n: count() }).from(transactions).get()!.n, COUNT);
  await sync(A);
  await sync(B);
  assert.deepEqual(getDigest(B.db), getDigest(A.db));
});
