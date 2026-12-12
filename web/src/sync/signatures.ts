// SPDX-License-Identifier: AGPL-3.0-only
import { fromBase64 } from "@pernce/core/bytes";
import { isAcceptableEd25519PublicKey, isCanonicalEd25519Signature } from "@pernce/core/ed25519Checks";
import { badRequest } from "./errors";

/** Ed25519 verification on the server, through WebCrypto (built into Node
 * and Workers; no dependency). Core's checks run first, so the server and
 * the clients agree on what counts (docs/sync-v2-plan.md 4.1): keys that
 * are small-order or not canonically encoded, and signatures with a
 * non-canonical S, are refused before WebCrypto sees them. The server never
 * signs, seals or opens anything. */
export async function verifyEd25519(sig: Uint8Array, message: Uint8Array, publicKey: Uint8Array): Promise<boolean> {
  if (!isAcceptableEd25519PublicKey(publicKey) || !isCanonicalEd25519Signature(sig)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, message);
  } catch {
    return false;
  }
}

/** base64 → bytes for a field the schema already checked; a 400 if not. */
export function bytes(b64: string, what: string, length?: number): Uint8Array {
  let out: Uint8Array;
  try {
    out = fromBase64(b64);
  } catch {
    throw badRequest(`${what} isn't valid base64.`);
  }
  if (length !== undefined && out.length !== length) throw badRequest(`${what} must be ${length} bytes.`);
  return out;
}
