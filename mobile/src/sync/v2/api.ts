// SPDX-License-Identifier: AGPL-3.0-only
import {
  authMessage,
  deleteAccountMessage,
  RELAY_LIMITS,
  toBase64,
  type ApproveLinkRequest,
  type CreateHandoffRequest,
  type CreateLinkRequest,
  type DevicesResponse,
  type HandoffsResponse,
  type HeadRequest,
  type JoinLinkRequest,
  type JoinedResponse,
  type KeysResponse,
  type LinkPollResponse,
  type LinkStatusResponse,
  type PollTokenResponse,
  type PostBatchResponse,
  type PullBatchesResponse,
  type RecoverConfirmResponse,
  type RecoverFinishRequest,
  type RotateRequest,
  type SignedListWire,
  type StartOverFinalizeRequest,
  type StartOverFinishRequest,
  type StartOverFinishResponse,
  type SyncV2ErrorCode,
  type TokenResponse,
  type VerifyRequest,
} from "@pernce/core";

/** The sync v2 HTTP API (core syncWire.ts, docs/sync-v2-plan.md 4.3).
 *
 * A device gets 15-minute access tokens by signing a timestamp. Rules:
 * - one signed request at a time (a shared promise, plus `lock` for tabs
 *   that share one device identity);
 * - `auth_replay`: retry once with a later timestamp;
 * - `clock_skew`: keep the offset from the server's time, retry once;
 * - a 401 on any other endpoint: get a new token once and retry;
 * - `device_removed` and `account_reset` end sync on this device. */

export class SyncV2Error extends Error {
  constructor(
    readonly status: number,
    /** `network` when the server couldn't be reached at all. */
    readonly code: SyncV2ErrorCode | "network",
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** What the API needs from the device: its id and a way to sign. */
export type DeviceSigner = { deviceId: string; sign(message: Uint8Array): Promise<Uint8Array> };

export type SyncV2ApiOptions = {
  /** The server's origin, e.g. "https://pernce.vercel.app". It is also the
   * audience devices sign for (SYNC_PUBLIC_ORIGIN on the server). */
  baseUrl: () => string | null;
  /** Null until this device is linked. */
  signer: () => Promise<DeviceSigner | null>;
  fetch?: typeof fetch;
  now?: () => number;
  /** The server says this device is out: removed, or the account reset. */
  onEnded?: (reason: "device_removed" | "account_reset") => void;
  /** Runs `fn` while no other holder of this device identity (another
   * browser tab) is signing. */
  lock?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Called with every account state a token or pull response carries. */
  onState?: (state: TokenResponse | PullBatchesResponse) => void;
};

const EXPIRY_MARGIN_MS = 30_000;
const REQUEST_TIMEOUT_MS = 60_000;

type Token = { accessToken: string; expiresAt: number };

export class SyncV2Api {
  private token: Token | null = null;
  private fetching: Promise<Token> | null = null;
  private clockOffset = 0;
  private lastTs = 0;

  constructor(private readonly opts: SyncV2ApiOptions) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  get audience(): string {
    const base = this.opts.baseUrl()?.replace(/\/+$/, "");
    if (!base) throw new SyncV2Error(0, "network", "No sync server is set up.");
    return base;
  }

  private async send(method: string, path: string, body?: unknown, token?: string): Promise<Response> {
    const base = this.audience;
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await (this.opts.fetch ?? fetch)(`${base}/api/sync/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: abort.signal,
      });
    } catch {
      throw new SyncV2Error(0, "network", "Couldn't reach the sync server. Check your connection.");
    } finally {
      clearTimeout(timer);
    }
  }

  private async parse<T>(res: Response): Promise<T> {
    let json: Record<string, unknown> | null = null;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      // no body
    }
    if (res.ok) return json as T;
    const code = (json?.error as SyncV2ErrorCode | undefined) ?? (res.status === 401 ? "unauthorized" : "internal");
    const err = new SyncV2Error(res.status, code, (json?.message as string | undefined) ?? `The sync server answered ${res.status}.`, json ?? {});
    if (code === "device_removed" || code === "account_reset") {
      this.token = null;
      this.opts.onEnded?.(code);
    }
    throw err;
  }

  private call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.send(method, path, body).then((r) => this.parse<T>(r));
  }

  /** A timestamp for a signature: the server's clock (as far as known),
   * always above the last one used. */
  private nextTs(): number {
    this.lastTs = Math.max(this.now() + this.clockOffset, this.lastTs + 1);
    return this.lastTs;
  }

  /** Runs a device-signed request with the single-flight and retry rules. */
  private async signed<T>(make: (signer: DeviceSigner, ts: number) => Promise<T>): Promise<T> {
    const signer = await this.opts.signer();
    if (!signer) throw new SyncV2Error(401, "unauthorized", "This device isn't linked.");
    const lock = this.opts.lock ?? ((fn) => fn());
    return lock(async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await make(signer, this.nextTs());
        } catch (e) {
          if (!(e instanceof SyncV2Error) || attempt >= 2) throw e;
          if (e.code === "clock_skew" && typeof e.body.serverTime === "number") this.clockOffset = e.body.serverTime - this.now();
          else if (e.code !== "auth_replay") throw e;
        }
      }
    });
  }

  private getToken(): Promise<Token> {
    this.fetching ??= this.signed(async (signer, ts) => {
      const res = await this.call<TokenResponse>("POST", "token", {
        deviceId: signer.deviceId,
        ts,
        sig: toBase64(await signer.sign(authMessage(this.audience, signer.deviceId, ts))),
      });
      this.opts.onState?.(res);
      this.token = { accessToken: res.accessToken, expiresAt: res.accessTokenExpiresAt };
      return this.token;
    }).finally(() => {
      this.fetching = null;
    });
    return this.fetching;
  }

  /** Gets a token now (and with it the account's state). */
  async refreshToken(): Promise<void> {
    this.token = null;
    await this.getToken();
  }

  private async authed<T>(method: string, path: string, body?: unknown): Promise<T> {
    let token = this.token && this.token.expiresAt - EXPIRY_MARGIN_MS > this.now() ? this.token : await this.getToken();
    let res = await this.send(method, path, body, token.accessToken);
    if (res.status === 401) {
      this.token = null;
      token = await this.getToken();
      res = await this.send(method, path, body, token.accessToken);
    }
    return this.parse<T>(res);
  }

  /** Forgets the token (this device left or was reset). */
  forget() {
    this.token = null;
    this.lastTs = 0;
  }

  // ---- public endpoints ----

  signup(email: string) {
    return this.call<{ ok: true }>("POST", "signup", { email });
  }
  verify(body: VerifyRequest) {
    return this.call<JoinedResponse>("POST", "verify", body);
  }
  createLinkRequest(body: CreateLinkRequest) {
    return this.call<PollTokenResponse>("POST", "link", body);
  }
  joinOffer(linkId: string, body: JoinLinkRequest) {
    return this.call<PollTokenResponse>("POST", `link/${linkId}/join`, body);
  }
  pollLink(linkId: string, pollToken: string) {
    return this.call<LinkPollResponse>("POST", `link/${linkId}/poll`, { pollToken });
  }
  recover(email: string) {
    return this.call<{ ok: true }>("POST", "recover", { email });
  }
  recoverConfirm(email: string, code: string) {
    return this.call<RecoverConfirmResponse>("POST", "recover/confirm", { email, code });
  }
  recoverFinish(body: RecoverFinishRequest) {
    return this.call<JoinedResponse>("POST", "recover/finish", body);
  }
  startOver(email: string) {
    return this.call<{ ok: true }>("POST", "start-over", { email });
  }
  startOverFinish(body: StartOverFinishRequest) {
    return this.call<StartOverFinishResponse>("POST", "start-over/finish", body);
  }
  /** Finishes a scheduled start over once its delay has elapsed (D6). The
   * caller signs with the new account key (it is in no account yet). */
  startOverFinalize(body: StartOverFinalizeRequest) {
    return this.call<StartOverFinishResponse>("POST", "start-over/finalize", body);
  }
  /** Cancels a scheduled start over from a linked device (D6). */
  cancelStartOver() {
    return this.authed<{ ok: true }>("POST", "start-over/cancel");
  }

  // ---- linked-device endpoints ----

  keys(from: number) {
    return this.authed<KeysResponse>("GET", `keys?from=${from}`);
  }
  devices() {
    return this.authed<DevicesResponse>("GET", "devices");
  }
  removeDevices(body: SignedListWire) {
    return this.authed<{ listVersion: number }>("POST", "devices/remove", body);
  }
  leave(body: SignedListWire) {
    return this.authed<{ listVersion: number }>("POST", "devices/leave", body);
  }
  postHead(body: HeadRequest) {
    return this.authed<{ ok: true }>("POST", "devices/head", body);
  }
  rotate(body: RotateRequest) {
    return this.authed<{ keyVersion: number }>("POST", "rotate", body);
  }
  /** Registers (or clears, with null) this device's Expo push token (#32). */
  pushToken(token: string | null) {
    return this.authed<{ ok: true }>("POST", "push-token", { token });
  }
  createOffer(linkId: string) {
    return this.authed<{ ok: true }>("POST", "link/offer", { linkId });
  }
  linkStatus(linkId: string) {
    return this.authed<LinkStatusResponse>("GET", `link/${linkId}`);
  }
  approveLink(linkId: string, body: ApproveLinkRequest) {
    return this.authed<{ listVersion: number }>("POST", `link/${linkId}/approve`, body);
  }
  postBatch(keyVersion: number, ciphertext: string) {
    return this.authed<PostBatchResponse>("POST", "batches", { keyVersion, ciphertext });
  }
  async pullBatches(since: number) {
    const page = await this.authed<PullBatchesResponse>("GET", `batches?since=${since}&limit=${RELAY_LIMITS.pullBatches}`);
    this.opts.onState?.(page);
    return page;
  }
  requestHandoff() {
    return this.authed<{ ok: true }>("POST", "handoffs/request");
  }
  listHandoffs() {
    return this.authed<HandoffsResponse>("GET", "handoffs");
  }
  createHandoff(body: CreateHandoffRequest) {
    return this.authed<{ ok: true }>("POST", "handoffs", body);
  }
  putHandoffChunk(id: string, n: number, data: string) {
    return this.authed<{ ok: true }>("PUT", `handoffs/${id}/chunks/${n}`, { data });
  }
  completeHandoff(id: string) {
    return this.authed<{ ok: true }>("POST", `handoffs/${id}/complete`);
  }
  getHandoffChunk(id: string, n: number) {
    return this.authed<{ data: string }>("GET", `handoffs/${id}/chunks/${n}`);
  }
  deleteHandoff(id: string) {
    return this.authed<{ ok: true }>("DELETE", `handoffs/${id}`);
  }

  /** Deletes the account: needs a fresh signature, under the same rules as
   * the token. */
  deleteAccount() {
    return this.signed(async (signer, ts) => {
      const body = { ts, sig: toBase64(await signer.sign(deleteAccountMessage(this.audience, signer.deviceId, ts))) };
      return this.authed<{ ok: true }>("DELETE", "account", body);
    });
  }
}
