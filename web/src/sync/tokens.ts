// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

// No database access in here: the sync routes' auth check (src/routes/sync.ts)
// only needs the signing secret. SESSION_SECRET reaches these functions as a
// parameter (SyncContext.config), never through process.env, because Workers
// have no process.env at import time.

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const AUDIENCE = "pernce-sync-v2";

/** A key for one purpose, derived from SESSION_SECRET so the sync server
 * needs no extra secret. Each label gives an unrelated key, so access
 * tokens ("sync-access-token") and email-code hashes ("sync-email-code")
 * can never stand in for one another. */
export function deriveSecret(secret: string | undefined, label: string): Buffer {
  if (!secret) {
    throw new Error("SESSION_SECRET is not set. Add it to .env.local (any long random string).");
  }
  return createHmac("sha256", secret).update(`pernce:${label}`).digest();
}

export type AccessClaims = { accountId: string; deviceId: string };

/** A 15-minute access token for one device of one account (4.3). */
export async function createAccessToken(secret: string, claims: AccessClaims, nowMs: number) {
  const expiresAt = nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000;
  const token = await new SignJWT({ did: claims.deviceId })
    .setSubject(claims.accountId)
    .setAudience(AUDIENCE)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(Math.floor(nowMs / 1000))
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .sign(deriveSecret(secret, "sync-access-token"));
  return { token, expiresAt };
}

/** The account and device in a valid access token, or null. */
export async function verifyAccessToken(secret: string | undefined, token: string | null | undefined, nowMs: number): Promise<AccessClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, deriveSecret(secret, "sync-access-token"), {
      audience: AUDIENCE,
      algorithms: ["HS256"],
      currentDate: new Date(nowMs),
    });
    if (typeof payload.sub !== "string" || typeof payload.did !== "string") return null;
    return { accountId: payload.sub, deviceId: payload.did };
  } catch {
    return null;
  }
}

export function bearerToken(header: string | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m ? m[1] : null;
}

/** 256 random bits for poll and recover tokens. */
export function newOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Opaque tokens are 256 random bits, so a plain SHA-256 is enough to make
 * a leaked table useless. */
export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newEmailCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Keyed, so a leaked table of 6-digit codes can't be reversed offline. */
export function hashEmailCode(secret: string, email: string, purpose: string, code: string): string {
  return createHmac("sha256", deriveSecret(secret, "sync-email-code")).update(`${email}:${purpose}:${code}`).digest("hex");
}
