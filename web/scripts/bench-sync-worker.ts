// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Times the sync v2 endpoints that check signatures against a running
 * `wrangler dev` (workerd, local D1), as docs/web-deployment.md measures
 * the free plan: wall time per request, a proxy for CPU where the work is
 * CPU-bound. Start wrangler dev with NODE_ENV=development (codes go to its
 * log), SESSION_SECRET and SYNC_PUBLIC_ORIGIN set to its own URL, then:
 *   tsx scripts/bench-sync-worker.ts <url> <wrangler log file>
 */
import { readFileSync } from "node:fs";
import { toBase64 } from "@pernce/core/bytes";
import { authBody, b64, envelope, linkRequestOf, newDevice, newLinkId, newSigner, signedList, transition } from "./sync-client";

const [base, logFile] = process.argv.slice(2);
async function call(method: string, path: string, body?: unknown, token?: string) {
  const t = performance.now();
  const res = await fetch(`${base}/api/sync${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return { json, ms: performance.now() - t };
}
const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const email = `bench-${Date.now()}@example.com`;
await call("POST", "/signup", { email });
await new Promise((r) => setTimeout(r, 500));
const code = [...readFileSync(logFile, "utf8").matchAll(/to (\S+): (\d{6}) is your Pernce code/g)].filter((m) => m[1] === email).at(-1)?.[2];
if (!code) throw new Error("no code in the wrangler log");
let account = newSigner();
const A = newDevice("A", "web");
const others = Array.from({ length: 6 }, (_, i) => newDevice(`D${i}`, "ios"));
await call("POST", "/verify", { email, code, accountPublicKey: toBase64(account.pub), ...signedList(account, { listVersion: 1, keyVersion: 1, issuedAt: Date.now(), devices: [A.entry] }), wrappedRecovery: b64(300), envelope: envelope() });

const tokenMs: number[] = [];
let access = "";
for (let i = 0; i < 20; i++) {
  const r = await call("POST", "/token", authBody(A, base, Date.now()));
  tokenMs.push(r.ms);
  access = r.json.accessToken;
}
let devices = [A.entry];
const approveMs: number[] = [];
for (const d of others) {
  const linkId = newLinkId();
  await call("POST", "/link", { linkId, req: linkRequestOf(d), mac: b64(32) });
  devices = [...devices, d.entry];
  const r = await call("POST", `/link/${linkId}/approve`, { ...signedList(account, { listVersion: devices.length, keyVersion: 1, issuedAt: Date.now(), devices }), envelope: envelope(), tag: b64(32) }, access);
  approveMs.push(r.ms);
}
const batchMs: number[] = [];
for (let i = 0; i < 20; i++) batchMs.push((await call("POST", "/batches", { keyVersion: 1, ciphertext: b64(3000) }, access)).ms);
const pullMs = (await call("GET", "/batches?since=0", undefined, access)).ms;
const next = newSigner();
const keys = await call("GET", "/keys", undefined, access);
const rot = await call(
  "POST",
  "/rotate",
  {
    fromVersion: 1,
    pulledSeq: 20,
    ...transition(account, { fromVersion: 1, newPub: next.pub, listVersion: devices.length + 1, cutoffHlc: `${Date.now()}-0000-n`, seq: 20 }),
    accountPublicKey: toBase64(next.pub),
    ...signedList(next, { listVersion: devices.length + 1, keyVersion: 2, issuedAt: Date.now(), devices }),
    envelopes: devices.map((d) => ({ deviceId: d.id, ...envelope() })),
    wrappedRecovery: b64(300),
    newRecoveryKey: false,
  },
  access,
);
account = next;
console.log(JSON.stringify({
  tokenMedianMs: +median(tokenMs).toFixed(1),
  approveMedianMs: +median(approveMs).toFixed(1),
  approveAt7DevicesMs: +approveMs.at(-1)!.toFixed(1),
  batch3KBMedianMs: +median(batchMs).toFixed(1),
  pull20BatchesMs: +pullMs.toFixed(1),
  keysMs: +keys.ms.toFixed(1),
  rotate7DevicesMs: +rot.ms.toFixed(1),
}, null, 2));
