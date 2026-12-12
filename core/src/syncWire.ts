// SPDX-License-Identifier: AGPL-3.0-only
/** The sync v2 HTTP API (docs/sync-v2-plan.md 4.2 to 4.11, section 5),
 * shared by the server (web/src/sync) and the client (mobile/src/sync).
 *
 * Every binary value travels as standard base64 (padded), except link ids
 * in paths and QR codes, which are base64url. Signed values (lists,
 * transitions) travel as the exact bytes that were signed. */

export type B64 = string;

export type SyncV2ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "invalid_code"
  | "rate_limited"
  | "signups_closed"
  | "email_unavailable"
  | "quota_exceeded"
  | "internal"
  | "not_found"
  /** 403: this device is no longer in the list */
  | "device_removed"
  /** 403: the account was started over; link again */
  | "account_reset"
  /** the request's timestamp is off; the body carries `serverTime` */
  | "clock_skew"
  /** an auth timestamp at or below the last one used */
  | "auth_replay"
  | "invalid_signature"
  /** a list that breaks the endpoint's list rule */
  | "invalid_list"
  | "key_changed"
  | "devices_changed"
  | "seq_changed"
  | "link_expired"
  | "link_taken"
  /** 410: the cursor is older than the oldest kept batch */
  | "cursor_expired"
  | "handoff_taken"
  /** 409: a scheduled start over was cancelled from a linked device (D6) */
  | "start_over_cancelled";

export type SyncV2Error = { error: SyncV2ErrorCode; message: string; serverTime?: number };

/** What token and pull responses say about the account, so devices learn
 * of rotations, removals and handoff requests without extra calls. */
export type AccountState = {
  keyVersion: number;
  listVersion: number;
  needsRotation: boolean;
  /** ms, when the current key version started (4.5, monthly rotation) */
  keyCreatedAt: number;
  /** devices waiting for a handoff that nobody is answering yet */
  handoffRequests: string[];
  /** ms, when a scheduled start over will run, so every linked device can
   * surface it and cancel it (D6, 4.7); absent when none is pending */
  startOverAt?: number | null;
};

export type EnvelopeWire = { data: B64; seed: B64 };
export type SignedListWire = { listBytes: B64; listSig: B64 };
export type TransitionWire = { transitionBytes: B64; sig: B64 };
/** A signed head report (core headReportMessage, pernce-head-v2). */
export type HeadReportWire = { deviceId: string; keyVersion: number; chainHead: B64; appliedSeq: number; stateDigest: B64; sig: B64 };

// ---- account creation (4.2) ----

export type SignupRequest = { email: string };

export type VerifyRequest = SignedListWire & {
  email: string;
  code: string;
  accountPublicKey: B64;
  wrappedRecovery: B64;
  envelope: EnvelopeWire;
};

/** Returned by verify, recover/finish and start-over/finish: the account,
 * and the cursor this device should start pulling batches from (0 for a
 * new account; the oldest kept batch after a recovery; the latest seq
 * after a start over, which wiped the relay). */
export type JoinedResponse = { accountId: string; cursor: number };
export type VerifyResponse = JoinedResponse;

// ---- auth (4.3) ----

export type TokenRequest = { deviceId: string; ts: number; sig: B64 };

export type TokenResponse = AccountState & {
  accessToken: string;
  /** ms */
  accessTokenExpiresAt: number;
  accountId: string;
};

export type DeleteAccountRequest = { ts: number; sig: B64 };

// ---- keys and devices (4.5) ----

export type KeysResponse = SignedListWire & {
  accountPublicKey: B64;
  keyVersion: number;
  listVersion: number;
  needsRotation: boolean;
  keyCreatedAt: number;
  /** this device's current envelope */
  envelope: EnvelopeWire | null;
  /** transitions to versions above `?from=`, in order */
  transitions: TransitionWire[];
  heads: HeadReportWire[];
};

export type DeviceStatusWire = { id: string; lastSeenAt: number | null; head: HeadReportWire | null };

export type DevicesResponse = SignedListWire & { devices: DeviceStatusWire[] };

export type RemoveDevicesRequest = SignedListWire;

export type RotateRequest = SignedListWire & {
  fromVersion: number;
  pulledSeq: number;
  transitionBytes: B64;
  transition: B64;
  accountPublicKey: B64;
  envelopes: (EnvelopeWire & { deviceId: string })[];
  wrappedRecovery: B64;
  /** this rotation also changed the recovery key (for the owner's email) */
  newRecoveryKey: boolean;
};

export type HeadRequest = { keyVersion: number; chainHead: B64; appliedSeq: number; stateDigest: B64; sig: B64 };

// ---- linking (4.4) ----

export type LinkRequestWire = {
  deviceId: string;
  name: string;
  platform: "ios" | "android" | "web";
  signPub: B64;
  boxPub: B64;
  adminPub: B64;
  replaces: string | null;
};

/** Mode 1: the new device posts its request before showing the QR code. */
export type CreateLinkRequest = { linkId: string; req: LinkRequestWire; mac: B64 };
/** Mode 2: a linked device opens an offer before showing the QR code. */
export type CreateOfferRequest = { linkId: string };
export type JoinLinkRequest = { req: LinkRequestWire; mac: B64 };
export type PollTokenResponse = { pollToken: string };

/** What the approving device sees (GET /link/:id). */
export type LinkStatusResponse = { status: "open" } | { status: "requested"; req: LinkRequestWire; mac: B64 };

export type ApproveLinkRequest = SignedListWire & { envelope: EnvelopeWire; tag: B64 };

/** What the new device sees (POST /link/:id/poll). */
export type LinkPollResponse =
  | { status: "pending" }
  | (SignedListWire & {
      status: "approved";
      accountId: string;
      accountEmail: string;
      accountPublicKey: B64;
      keyVersion: number;
      envelope: EnvelopeWire;
      tag: B64;
    });

// ---- recovery and start over (4.6, 4.7) ----

export type RecoverConfirmResponse = SignedListWire & {
  recoverToken: string;
  accountPublicKey: B64;
  keyVersion: number;
  wrappedRecovery: B64;
};

export type RecoverFinishRequest = SignedListWire & { recoverToken: string; envelope: EnvelopeWire };

export type StartOverFinishRequest = SignedListWire & {
  email: string;
  code: string;
  accountPublicKey: B64;
  wrappedRecovery: B64;
  envelope: EnvelopeWire;
};

/** A start over either runs at once (no delay, or the delay has elapsed),
 * returning the joined account, or it is scheduled for `startOverAt` ms,
 * when any linked device could still cancel it (D6, 4.7). */
export type StartOverScheduled = { scheduled: true; startOverAt: number };
export type StartOverFinishResponse = JoinedResponse | StartOverScheduled;

/** POST /start-over/finalize: the recovering device returns once the delay
 * has elapsed and proves it holds the new account key (D6). */
export type StartOverFinalizeRequest = { accountPublicKey: B64; ts: number; sig: B64 };

// ---- the relay (4.10, 4.11) ----

export type PostBatchRequest = { keyVersion: number; ciphertext: B64 };
export type PostBatchResponse = { seq: number };

/** Registers (or clears, with null) this device's Expo push token, so the
 * server can silently wake it after another device stores a batch (#32). */
export type PushTokenRequest = { token: string | null };

export type BatchWire = { seq: number; keyVersion: number; deviceId: string; ciphertext: B64 };

export type PullBatchesResponse = AccountState & {
  batches: BatchWire[];
  /** pass as `since` next time */
  cursor: number;
  hasMore: boolean;
  /** the account's latest seq when this page was read */
  seq: number;
  /** every device's head report, on the last page only (hasMore false),
   * so each sync compares state digests (4.12) */
  heads: HeadReportWire[];
};

export type CreateHandoffRequest = {
  handoffId: string;
  targetDeviceId: string;
  keyVersion: number;
  sealedDesc: B64;
  size: number;
  chunks: number;
};

export type HandoffWire = {
  handoffId: string;
  sourceDeviceId: string;
  keyVersion: number;
  sealedDesc: B64;
  size: number;
  chunks: number;
};

export type HandoffsResponse = { handoffs: HandoffWire[] };
export type HandoffChunkWire = { data: B64 };
