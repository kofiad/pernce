// SPDX-License-Identifier: AGPL-3.0-only
/** Silent push through Expo's push service (#32, docs/sync-v2-plan.md).
 * After a device stores a batch, the server wakes the account's other
 * devices so they sync without fast polling. It's a `content-available`
 * data push with no visible notification; best-effort, correctness never
 * depends on it (the app also syncs on open, on foreground, after an edit
 * and on a 60 s foreground fallback).
 *
 * A `Pusher` is one async function, like the `Mailer`: it takes the tokens
 * to wake and returns the ones Expo rejected as no longer registered, so
 * the caller can drop them. Host-neutral (a plain `fetch`, no SDK), so it
 * runs on Node and on Workers alike and adds nothing to the bundle. */

export type Pusher = (tokens: string[]) => Promise<{ invalidTokens: string[] }>;

/** What the pusher reads from the environment. */
export type PushEnv = {
  /** The Expo push endpoint; defaults to Expo's. Overridable for tests. */
  EXPO_PUSH_URL?: string;
  /** Optional Expo access token, if the project turns on push security
   * (https://docs.expo.dev/push-notifications/sending-notifications/#additional-security). */
  EXPO_ACCESS_TOKEN?: string;
};

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
/** Expo accepts at most 100 messages per request. */
const MAX_PER_REQUEST = 100;
/** The batch upload waits for the wake-up, so a slow push service gives
 * up rather than holding every upload. */
const TIMEOUT_MS = 3000;

/** One silent message for a token: no title or body, `_contentAvailable`
 * so iOS wakes the app in the background, high priority on Android. */
function wakeMessage(token: string) {
  return { to: token, data: { type: "sync" }, _contentAvailable: true, priority: "high" as const };
}

/** Expo's per-message ticket: `ok`, or an error whose `details.error` says
 * `DeviceNotRegistered` when the token is dead. */
type Ticket = { status: "ok" } | { status: "error"; message?: string; details?: { error?: string } };

/** Sends the silent wake to every token through Expo's HTTP API. Returns
 * the tokens Expo reported as `DeviceNotRegistered` so they can be dropped.
 * Never throws: a push failure must not fail the batch that triggered it;
 * it logs and reports no invalid tokens. */
export function expoPusher(env: PushEnv): Pusher {
  const url = env.EXPO_PUSH_URL || EXPO_PUSH_URL;
  return async (tokens) => {
    const invalidTokens: string[] = [];
    for (let i = 0; i < tokens.length; i += MAX_PER_REQUEST) {
      const chunk = tokens.slice(i, i + MAX_PER_REQUEST);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            ...(env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
          },
          body: JSON.stringify(chunk.map(wakeMessage)),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) {
          console.error(`Expo push returned ${res.status}`);
          continue;
        }
        const body = (await res.json()) as { data?: Ticket[] };
        const tickets = body.data ?? [];
        tickets.forEach((t, j) => {
          if (t.status === "error" && t.details?.error === "DeviceNotRegistered") invalidTokens.push(chunk[j]);
        });
      } catch (err) {
        console.error("Expo push failed:", err);
      }
    }
    return { invalidTokens };
  };
}
