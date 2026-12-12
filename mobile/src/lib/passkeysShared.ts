// SPDX-License-Identifier: AGPL-3.0-only
/** Passkey-protected backups (#37): what the native (passkeys.ts) and web
 * (passkeys.web.ts) sides share. No server takes part: the passkey is made
 * for the pernce.com relying party only so that its PRF output (32 bytes,
 * WebAuthn's `prf` extension) can wrap a backup's key. The challenge is
 * random and never checked, since nothing here is signing in.
 *
 * A passkey that can't evaluate PRF (some third-party password managers, a
 * security key without hmac-secret) is refused with kind "no_prf" (M39f).
 * Closing the system sheet is "cancelled", which the UI doesn't report.
 * No Expo imports, so the tests run it in Node with a fake driver. */

export type PasskeyFailureKind = "cancelled" | "no_prf" | "failed";

export class PasskeyFailure extends Error {
  constructor(
    readonly kind: PasskeyFailureKind,
    message: string,
  ) {
    super(message);
    this.name = "PasskeyFailure";
  }
}

export const isPasskeyCancelled = (e: unknown) => e instanceof PasskeyFailure && e.kind === "cancelled";

/** What the platform side does: one WebAuthn create or get, with the PRF
 * extension evaluated for `salt`. Raw bytes in and out. */
export type PasskeyDriver = {
  create(o: { rpId: string; challenge: Uint8Array; userId: Uint8Array; salt: Uint8Array }): Promise<{
    credentialId: Uint8Array;
    /** The PRF output, when the platform evaluates it at creation (iOS 18). */
    prf: Uint8Array | null;
    /** prf.enabled, or null when the platform didn't say. */
    prfEnabled: boolean | null;
  }>;
  get(o: { rpId: string; challenge: Uint8Array; credentialId: Uint8Array | null; salt: Uint8Array }): Promise<{ credentialId: Uint8Array; prf: Uint8Array | null }>;
};

/** The relying party: PASSKEY_RP_ID (app.config.ts, `configured`), pernce.com by default.
 * The apps prove it with pernce.com's associated-domain files, and the
 * personal web app on pernce.vercel.app with pernce.com's
 * /.well-known/webauthn (related origins). In a browser on localhost (dev,
 * tests) it is the page's own host, as WebAuthn requires. */
export function passkeyRpId(configured: unknown, hostname?: string): string {
  if (hostname === "localhost" || hostname === "127.0.0.1") return hostname;
  return typeof configured === "string" && configured ? configured : "pernce.com";
}

const NAME = "Pernce backups";

const noPrf = () => new PasskeyFailure("no_prf", "Your passkey provider can’t protect backups. Your backups are still protected by your recovery key.");

/** Adds a passkey for backups: creates it, then (where creation doesn't
 * evaluate PRF, as on Android and most browsers) unlocks it once to get the
 * PRF output. The caller keeps only the public values derived from `prf`. */
export async function addBackupPasskey(
  driver: PasskeyDriver,
  rpId: string,
  random: (n: number) => Uint8Array,
): Promise<{ credentialId: Uint8Array; prfSalt: Uint8Array; prf: Uint8Array }> {
  const prfSalt = random(32);
  const made = await driver.create({ rpId, challenge: random(32), userId: random(16), salt: prfSalt });
  if (made.prf?.length === 32) return { credentialId: made.credentialId, prfSalt, prf: made.prf };
  if (made.prfEnabled === false) throw noPrf();
  const got = await driver.get({ rpId, challenge: random(32), credentialId: made.credentialId, salt: prfSalt });
  if (got.prf?.length !== 32) throw noPrf();
  return { credentialId: made.credentialId, prfSalt, prf: got.prf };
}

/** Unlocks the backup's passkey for its salt and returns the PRF output.
 * `credentialId` narrows the system sheet to that passkey. */
export async function unlockBackupPasskey(
  driver: PasskeyDriver,
  rpId: string,
  random: (n: number) => Uint8Array,
  credentialId: Uint8Array,
  prfSalt: Uint8Array,
): Promise<Uint8Array> {
  const got = await driver.get({ rpId, challenge: random(32), credentialId, salt: prfSalt });
  if (got.prf?.length !== 32) throw noPrf();
  return got.prf;
}

export const passkeyUser = { name: NAME, displayName: NAME };

/** Sorts a platform error into a PasskeyFailure. Cancelling, a timeout and
 * "not allowed" (the web's catch-all for a closed sheet) are "cancelled". */
export function passkeyFailure(e: unknown): PasskeyFailure {
  if (e instanceof PasskeyFailure) return e;
  const err = e as { name?: unknown; code?: unknown; message?: unknown } | null;
  const text = [err?.name, err?.code, err?.message].filter((x) => typeof x === "string").join(" ");
  // 1001 is ASAuthorizationError.canceled on iOS, matched only as the code.
  if (/cancel|NotAllowedError|AbortError/i.test(text) || String(err?.code) === "1001") return new PasskeyFailure("cancelled", "Cancelled");
  return new PasskeyFailure("failed", typeof err?.message === "string" && err.message ? err.message : "The passkey didn’t work.");
}
