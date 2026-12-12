# How WhatsApp does encryption, multi-device and backups (research)

Status: research, 2026-12-06. It feeds the sync and backup work tracked in
the GitHub epic "Free, end-to-end encrypted sync and backups". It refines
`docs/sync-v2-plan.md`, which stays the detailed design for linked devices.
Section 6 lists what this research changes in that plan. `docs/sync.md`
still describes the code as it is today.

**Decisions this research works under** (owner, 2026-12-06):

1. Pernce is **fully free**. There's no paid sync add-on and no donations, so
   the hosting bill has to stay near zero.
2. Sync ships in **every** build, including the store app, and the
   api.pernce.com Worker gets deployed.
3. The server becomes a **relay**, as WhatsApp's is for messages. It holds
   undelivered changes and the device list. Full history lives on the
   devices and in encrypted backups in the user's own iCloud or Google
   Drive.
4. The work builds on the v2 plan (linked devices) instead of starting over.

## Contents

1. Sources
2. End-to-end encryption
3. Multiple devices
4. Backups to iCloud and Google Drive
5. What WhatsApp's server keeps, and what it costs
6. What Pernce should copy, adapt or skip
7. Proposed design for Pernce (relay and backups)
8. Hosting budget on Cloudflare's free plan
9. Open questions and risks

## 1. Sources

Primary sources, read in full:

- **WhatsApp Encryption Overview**, technical white paper, version 10,
  2026-10-30 (40 pages),
  <https://www.whatsapp.com/security/WhatsApp-Security-Whitepaper.pdf>. Cited
  below as **[WP]**. This is the first time the PDF was read directly: the
  v2 plan's research had to rely on second-hand quotes, and the details it
  marked *unverified* are settled here.
- **Security of End-To-End Encrypted Backups**, WhatsApp security
  whitepaper, version 3, 2026-10-08 (17 pages),
  <https://www.whatsapp.com/security/WhatsApp_Security_Encrypted_Backups_Whitepaper.pdf>.
  Cited as **[BK]**.
- **WhatsApp Key Transparency Overview**, version 1, 2023-08-22,
  <https://www.whatsapp.com/security/WhatsApp-Key-Transparency-Whitepaper.pdf>.
  Cited as **[KT]**.
- **NCC Group, "WhatsApp End-to-End Encrypted Backups" security assessment**,
  public report, 2021-10-27,
  <https://fox-it.com/media/fzwdxklh/_ncc_group_whatsapp_e001000m_report_2021-10-27_v12.pdf>.
  Cited as **[NCC]**.

Secondary sources (abstracts, announcements, help pages):

- Davies, Faller, Gellert, Handirk, Hesse, Horváth, Jager, "Security
  Analysis of the WhatsApp End-to-End Encrypted Backup Protocol", a major
  revision of their CRYPTO 2023 paper, <https://eprint.iacr.org/2023/843>.
  Only the abstract could be read (the PDF download was refused). Cited as
  **[DFG+23]**.
- Meta engineering: [multi-device (2021)](https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/),
  [E2EE backups (2021)](https://engineering.fb.com/2021/09/10/security/whatsapp-e2ee-backups/),
  [key transparency (2023)](https://engineering.fb.com/2023/04/13/security/whatsapp-key-transparency/),
  [key transparency comes to Messenger (2025)](https://engineering.fb.com/2025/11/20/security/key-transparency-comes-to-messenger/),
  [strengthening E2EE backups (2026-05)](https://engineering.fb.com/2026/05/01/security/meta-strengthening-end-to-end-encrypted-backups/).
- [Passkey-encrypted backups announcement (2025-10-30)](https://about.fb.com/news/2025/10/making-it-easier-to-encrypt-whatsapp-chat-backups/).
- WhatsApp help centre: [linked devices](https://faq.whatsapp.com/1317564962315842),
  [linked devices on the Business app](https://faq.whatsapp.com/647349420360876),
  [chat backup](https://faq.whatsapp.com/481135090640375/?cms_platform=iphone),
  [chat transfer](https://faq.whatsapp.com/209942271778103/?cms_platform=android);
  [privacy policy (archived 2021 revision)](https://www.whatsapp.com/legal/privacy-policy-eea/revisions/20210104)
  for the 30-day retention of undelivered messages.
- Press coverage of the [Google Drive quota change (2023)](https://www.androidcentral.com/apps-software/google-just-made-a-huge-change-to-how-whatsapp-backups-work-on-android)
  and of [WhatsApp's own backup storage on iOS (2026)](https://www.macrumors.com/2026/07/14/whatsapp-backup-cloud-provider-for-ios/).
- [Cloudflare's key transparency auditor](https://blog.cloudflare.com/key-transparency),
  [NCC's AKD review (2023)](https://www.nccgroup.com/research/public-report-whatsapp-auditable-key-directory-akd-implementation-review/).

For building it: [Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth),
[react-native-cloud-storage](https://react-native-cloud-storage.oss.kuatsu.de/docs/intro),
[react-native-passkeys](https://app.unpkg.com/react-native-passkeys@0.4.1/files/CHANGELOG.md),
[Cloudflare Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits),
[Workers limits](https://developers.cloudflare.com/workers/platform/limits).

## 2. End-to-end encryption

### 2.1 Keys [WP p.4–5]

Every device (not account) generates its own keys at install:

| Key | Type | Lifetime |
|---|---|---|
| Identity Key | Curve25519 key pair | Long-term, per install |
| Signed Pre Key | Curve25519, signed by the Identity Key | Rotated periodically |
| One-Time Pre Keys | A queue of Curve25519 key pairs | Each used once, replenished |
| Root Key, Chain Keys | 32 bytes | Per session, ratcheted |
| Message Key | 80 bytes: AES-256 key, HMAC-SHA256 key, IV | One per message |

At registration a client uploads the public Identity Key, the Signed Pre
Key with its signature, and a batch of One-Time Pre Keys. The server stores
only public keys [WP p.5].

### 2.2 Sessions: X3DH [WP p.13–15]

To message someone, a device fetches each recipient device's key bundle and
computes

```text
master_secret = ECDH(I_initiator, S_recipient) || ECDH(E_initiator, I_recipient)
             || ECDH(E_initiator, S_recipient) || ECDH(E_initiator, O_recipient)
```

(the last term is left out if the one-time keys have run out), then derives
a Root Key and Chain Keys with HKDF. The initiator can send straight away,
and puts its setup data in each message header until the recipient
replies. The whitepaper describes only this classic X3DH construction. It
mentions no post-quantum key agreement (PQXDH, ML-KEM), so as of v10 there
is none in the published design.

### 2.3 Messages: the Double Ratchet [WP p.15–16]

- Message Key = HMAC-SHA256(Chain Key, 0x01); next Chain Key =
  HMAC-SHA256(Chain Key, 0x02). This is the "hash ratchet", which gives
  forward secrecy within a chain.
- Each round trip performs a new ECDH: `Chain Key, Root Key = HKDF(Root Key,
  ECDH(E_sender, E_recipient))`. This is the "DH ratchet", which heals the
  session after a key compromise.
- Content is encrypted with AES-256-CBC and HMAC-SHA256 (encrypt-then-MAC).
- Messages can arrive late, out of order, or not at all.

### 2.4 Media, groups and the rest

- **Attachments** [WP p.17]: a random AES-256 key and a random HMAC key per
  file. The ciphertext goes to a blob store. The message carries the keys,
  the SHA-256 of the ciphertext and a pointer, so the blob store learns
  nothing. Section 3.4 shows history transfer reusing this pattern.
- **Groups** use Sender Keys [WP p.17–18]: each member sends a chain key and
  a signing key to every member device over the pairwise sessions, then
  sends one ciphertext that the server fans out. When anyone leaves, every
  sender key is replaced.
- **Calls** use SRTP with a master secret per call, sent end to end [WP
  p.21]. **Live location** uses a "fast ratchet" with D dimensions of chain
  keys, so that a receiver can skip N steps in about N/M + M operations
  [WP p.23–25].
- **Transport** [WP p.35]: Noise Pipes (Curve25519, AES-GCM, SHA-256).
  Clients authenticate with a Curve25519 key pair, so **the server stores no
  authentication secrets** and a leaked user table reveals no credentials.
- **Key verification** [WP p.33]: a QR code, or a 60-digit number made of
  two 30-digit fingerprints. Each fingerprint is the sorted Identity Keys of
  all the user's devices plus the user id, hashed with iterated SHA-512 5,200
  times, truncated to 30 bytes, and read as six groups of five digits.
- **Key transparency** [KT]: every Identity Key change goes into an
  Auditable Key Directory, a Merkle prefix tree (Blake3, VRF-placed leaves,
  epochs every 5 minutes) whose root is signed by a key built into the app.
  Clients check lookup proofs when you open a contact's encryption page.
  Anyone can audit the append-only proofs, which are published to a WORM S3
  bucket with 5-year retention, and Cloudflare runs an independent auditor.
  Removed keys are tombstoned, and tombstones must be contiguous. Messenger
  adopted the same library in 2025.
- **Business Cloud API**: when it's linked as a companion, the primary
  generates a new Identity Key, which invalidates every companion and
  session, and chats with it are no longer counted as end-to-end encrypted
  [WP p.5, p.36–38].

## 3. Multiple devices

### 3.1 Primary and companions [WP p.3–5]

One **primary** phone per account, which is the one registered with the
phone number (Android or iPhone only), plus up to **four companions**
(desktop, web, tablet, other phones) [help centre]. Each companion has its
own Identity Key: "If the encryption keys of one device are compromised, an
attacker cannot use them to decrypt the messages sent to other devices,
even devices registered to the same user" [WP p.3]. There is no password
anywhere. The phone number identifies the account, and the primary phone
vouches for each companion.

Help-centre rules: companions disconnect if the primary hasn't been used for
**14 days**. On the Business app, a companion that is itself inactive for
**30 days** is logged out.

### 3.2 Linking by QR code [WP p.5–6]

1. The companion shows a QR code holding its public Identity Key
   `I_companion` and a random 32-byte **Linking Secret Key** `L_companion`.
   `L_companion` never goes to the server.
2. The primary scans it and builds Linking Metadata and a new device list.
3. The primary signs the companion: `A_sig = Sign(I_primary, 0x0600 ||
   L_metadata || I_companion)`.
4. The primary signs the new list: `ListSig = Sign(I_primary, 0x0602 ||
   ListData)`.
5. It sends `L_data = (L_metadata, I_primary, A_sig)` with
   `HMAC-SHA256(L_companion, L_data)` through the server. The server stores
   the list and forwards the rest.
6. The companion checks the HMAC, which proves the payload came from the
   phone that scanned *its* QR code, and checks `A_sig`. It then
   countersigns: `D_sig = Sign(I_companion, 0x0601 || L_metadata ||
   I_companion || I_primary)`.
7. The companion uploads both signatures and its pre-keys.

The signatures use XEdDSA-style "Curve25519 signatures" and distinct
two-byte prefixes for domain separation (0x0600 account, 0x0601 device,
0x0602 list, 0x0605/0x0606 Cloud API).

### 3.3 Linking by an 8-character code [WP p.6–13]

The companion shows a random **40-bit** code as 8 Base32 characters. Both
sides derive AES keys from it with **PBKDF2-HMAC-SHA256, 2^17 iterations**
and fresh salts, and use them to AES-CTR-encrypt ephemeral X25519 public
keys ("Companion Hello" and "Primary Hello"). They do ECDH, and the
companion sends a key bundle encrypted with AES-GCM under an HKDF of the
shared secret. The final `L_companion = HKDF(ECDH_ephemeral ||
ECDH(I_companion, I_primary) || random root secret, "adv_secret")`. A wrong
code makes the GCM check fail. The user gets three tries, and then the flow
continues as for the QR code.

**Assessment.** This is an "encrypted key exchange" built by hand, not a
standard PAKE. The server relays the hellos. Encrypted with AES-CTR (no
authentication) under a key derived from 40 bits, a hello doesn't directly
confirm a guess, but the later GCM-sealed bundle does. A malicious relay
that also impersonates one side can therefore test guesses offline:
2^40 × 2^17 ≈ 2^57 PBKDF2 compressions in the worst case, and it has to
finish within the linking window to be useful. This backs up the v2 plan's
decision D7: a typed code needs a real PAKE (CPace), not a MAC under a
short code.

### 3.4 Sending to every device: client fan-out [WP p.13, p.20]

The sender encrypts each message **once per device**, over a separate
pairwise Signal session, to every device of the recipient **and to its own
other devices**. The server doesn't fan out 1:1 messages. Before using a
companion's keys, a sender checks `A_sig` and `D_sig` against the primary's
Identity Key [WP p.14].

**Sender-side backfill** [WP p.20]: the server compares a hash of the
devices the sender listed with its own records. If they differ, it tells
the sender to refresh the list and re-encrypt for the missing devices.
This is allowed only for a short time after sending, and never for devices
whose identity changed.

**In-chat device consistency** [WP p.16–17]: every encrypted payload
carries the timestamps of both parties' latest signed device lists and
flags for whether companions exist, so clients notice a list the server
held back.

### 3.5 History transfer at link time [WP p.20–21]

"Immediately after linking a companion device, the primary device
end-to-end encrypts a copy of messages from recent chats" into **bundles**
encrypted like media attachments: random keys, ciphertext in the blob
store, keys sent over the pairwise session. After the companion has
unpacked a bundle, **it deletes the blob pointer and keys**. This is how a
new device gets history from a server that keeps no messages.

**Phone to phone** (switching phones), there is also [chat
transfer](https://faq.whatsapp.com/209942271778103/?cms_platform=android):
the old phone scans a QR code on the new one, and the history goes over
the local network, encrypted, without passing through the cloud. It works
only between phones on the same OS.

### 3.6 App State Sync ("syncd") [WP p.25–32]

This is the part closest to Pernce. Settings and metadata (mute, pin,
archive, starred, contact names, recent stickers), **but not message
content**, are kept as encrypted **collections** (index → value
dictionaries).

- **Mutations** (SET or REMOVE) are grouped into **patches** that move a
  collection from version N to N+1. The **server keeps a queue of patches
  from the last X days**, and a server process, the **Base Roller**,
  compacts them into **snapshots** that new devices download. So for app
  state, **WhatsApp's server does keep the full encrypted state**, in
  compacted form. It is not a relay here.
- **Encryption**: HKDF of a shared **Base Key** gives an Index MAC key, a
  Value Encryption key, a Value MAC key, a Snapshot MAC key and a Patch MAC
  key. The server sees only `HMAC(index)`, so it can coalesce updates to
  the same record without learning which record it is. Values are
  AES-256-CBC with HMAC-SHA512 (encrypt-then-MAC), with the operation and
  KeyID as associated data and **random padding** to hide record sizes.
- **Anti-tampering**: each patch carries a **PatchMAC** (an HMAC over the
  mutation MACs, the version and the collection name) and a **SnapshotMAC**
  over an **LtHash16** of the whole state. LtHash is a 1024-bit homomorphic
  set hash: `new = old − hash(overwritten) + hash(new)`. Any snapshot the
  server builds can be checked against the clients' running digest. This
  stops the server from dropping, reordering, replaying or rolling back
  mutations.
- **Keys** are shared **device to device** over the pairwise sessions,
  never through the server in a form it can read. A KeyID is a 4-byte epoch
  plus a 2-byte device id (the lowest device id wins a race). Keys are
  rotated **whenever a device is removed and periodically (for example
  monthly)**. A key records a **fingerprint** of the device list it was
  shared with, and keys from devices the primary hasn't authorised are
  ignored.
- After a rotation, **old records stay under old keys** until an
  asynchronous **catch-up** re-encrypts them. "Post-rotation update
  obfuscation" re-encrypts some extra records alongside each real update,
  so the server can't tell which old index was updated. The device that
  removes another writes a patch expiring all keys up to the current epoch.

### 3.7 Device removal and expiry [WP p.34–35]

- When a companion is removed, the primary uploads a new signed device
  list. The primary also **re-signs the list periodically** even when
  nothing has changed.
- **Signed device lists expire after at most 35 days.** Past that, other
  clients talk only to the primary. When a new list timestamp turns up
  inside an encrypted message, receivers cut the old list's lifetime to 48
  hours. These timers limit how long a compromised companion, working with
  the server, can keep receiving messages.
- To revoke every companion at once, reinstall the app on the primary,
  which generates a new Identity Key.

## 4. Backups to iCloud and Google Drive

### 4.1 Where backups live

Backups go into the user's own cloud: **iCloud on iPhone, Google Drive on
Android** [BK p.3]. WhatsApp pays nothing for that storage.

- **Google Drive** backups have counted against the user's Drive quota
  since the 2023–2024 change (2018 to 2023 they were exempt). A backup that
  doesn't fit doesn't complete [press, 2023].
- **iCloud** backups use the user's iCloud storage [help centre].
- **New in 2026: first-party storage.** WhatsApp now also stores encrypted
  backups on its own servers, with the same encryption [BK p.4, p.10].
  Press reports describe an iOS "Backup provider" option with 2 GB free
  [MacRumors 2026-07; iPhone in Canada 2026-11]. Pernce won't copy this
  (cost; see section 6).
- Backups run only on the **primary** device [BK p.4]. WhatsApp tells users
  who turn on encrypted backups to **exclude WhatsApp from the phone's
  device-level backup**, so a plaintext copy doesn't sit in an iCloud
  device backup [BK p.4].

Before 2021, backups weren't end-to-end encrypted, and Apple or Google
could read them. NCC calls that the gap the project closed [NCC p.6].

### 4.2 The backup key and the three ways to protect it [BK p.3–4, p.7–11]

The client makes a random 256-bit backup key **K**, which "is never
transmitted outside of the client unencrypted". K is then protected by one
of:

1. **A 64-digit encryption key.** The user stores it. "The key is not sent
   to the HSM Backup Key Vault", nor to any server [BK p.3, p.10].
2. **A password**, through the **HSM Backup Key Vault** and **OPAQUE**
   (an augmented PAKE, now RFC 9807; Meta's implementation is `opaque-ke`
   in Rust):
   - Registration: the OPAQUE handshake gives the client an export key
     `OPAQUE_K` that depends on both the password and an HSM-held OPRF
     seed. K is encrypted with AES-GCM-128 under the first 16 bytes of
     `OPAQUE_K` and stored in the vault [BK p.8]. The server learns neither
     the password nor K.
   - Retrieval: an OPAQUE login. The HSM **decrements an attempt counter**
     before answering, and after **10 failures** the record is locked for
     good [NCC p.7; BK p.3].
   - The HSMs run on a majority-consensus replica fleet in **7 or more
     data centres**. Their code is **immutable once commissioned**, and a
     Merkle tree rooted in the HSM stops old records being swapped back in
     [BK p.6; NCC p.7].
   - Clients pin the HSM fleet keys. Since 2026 the fleet keys are also
     delivered over the air in a "Validation Bundle" signed by
     **Cloudflare's key transparency service and countersigned by Meta**,
     which anyone can audit with Meta's `mbt` tool [BK p.12–17].
3. **A passkey** (since 2025-10). The passkey's PRF output, unlocked on
   the device by Face ID, Touch ID or the PIN, is **combined with a
   server-held `ServerCipherKey`**, so neither side alone can derive the
   wrapping key [BK p.4, p.10–11].

**Key hierarchy** of the first-party variant [BK p.11]: a random
**Encapsulation Key**, protected by the chosen method, wraps a random
**Backup Root Key** (AES-256-GCM, kept in the backup metadata). Content and
metadata keys derive from the root key: **per-file random media keys**,
per-file metadata keys from HKDF(root, file identity), and file names that
are HMACs keyed from the root, so two users with the same photo get
unrelated ids. Changing the password **re-runs only the OPAQUE
registration**, with no re-encryption [BK p.12].

### 4.3 What the audits found

- **[NCC] (2021)**: 1 high, 9 medium, 7 low and 6 informational findings.
  The high one was a **512-bit RSA signing key** that would have let an
  attacker impersonate the HSM. The mediums included missing Unicode
  normalisation of passwords (Pernce's v1 already applies NFC), weak
  password rules, OPRF input validation, and a "compromised backend can
  force a known export key". 15 were fixed before launch. WhatsApp left
  some as accepted risks:
  - *Weak password hashing*: client-side PBKDF2 with 100,000 iterations,
    with no memory-hard function "because many of our users have phones
    with low memory" [NCC p.22].
  - *One-time device compromise leaks K for good*: changing K means
    re-uploading the whole backup, which costs users bandwidth [NCC p.22].
  - *Backup key on the device*: in the iOS Keychain, but not in
    hardware-backed storage on every Android phone [NCC p.23].
- **[DFG+23]**: a formal (UC) analysis found that "a corrupted server can
  under certain conditions make more password guesses than what previous
  analysis suggests", so the 10-guess limit holds only while the server
  side (the HSM fleet and its keys) is honest. The full paper couldn't be
  retrieved, so the exact conditions aren't stated here.

**What this means for Pernce:** a short password protects a backup only if
something trustworthy rate-limits the guesses. WhatsApp pays for a
multi-site HSM fleet, ceremonies, audits and transparency logs to provide
that, and it is still the weakest part of their design. **Pernce can't
afford an HSM, so it should not offer password-protected backups.** A file
in iCloud or Drive protected by a password can be attacked offline by
anyone who obtains it, including Apple, Google or an account thief. The
safe options are a high-entropy key (the recovery key) and a passkey.

## 5. What WhatsApp's server keeps, and what it costs

| Data | Kept on the server? | How long |
|---|---|---|
| Messages | **Only until delivered**, then deleted | Undelivered: up to **30 days** [privacy policy] |
| Media | Encrypted blob | Up to 30 days, longer for forwarding [privacy policy] |
| History bundles for new companions | Encrypted blob | Until the companion unpacks it [WP p.20–21] |
| App state | **Yes**: a patch queue (last X days) plus compacted snapshots | For as long as the account exists [WP p.26] |
| Device lists, public keys, signatures | Yes | Account lifetime |
| Backup keys (password option) | Encrypted in the HSM vault | Until the backup is deleted |
| Backups | **No**, they're in the user's iCloud or Drive (first-party optional since 2026) | — |

So WhatsApp is a relay **for messages**, and that's what makes its storage
bill small: history lives on the devices and in the user's own cloud.
Relay-only depends on three things that WhatsApp built and Pernce has to
build too:

1. **A way for a new device to get history** without the server holding
   it: the linking device sends it encrypted, through a blob that is
   deleted after download (3.5).
2. **Backups in the user's cloud**, so that losing every device doesn't
   mean losing the data (4).
3. **A delivery window** (30 days). A device offline for longer misses
   changes and has to catch up from a peer or a backup.

**Caveat for Pernce.** Pernce's records (accounts, transactions, budgets)
look more like WhatsApp's *app state* (small, structured, edited in place,
needed in full on every device) than like messages. For app state,
WhatsApp does keep the full encrypted state on its server. Following the
owner's decision, the design below is relay-only anyway. The cost is that
a device offline for more than 30 days, or a new device, needs another
device online, or a backup, to catch up. Section 9 records this trade-off.

## 6. What Pernce should copy, adapt or skip

| WhatsApp | Pernce | Why |
|---|---|---|
| Per-device identity keys, no password | **Copy** (v2 plan, unchanged) | Removes the shared password. The server stores only public keys, as with Noise client auth. |
| QR linking with a secret in the QR code and an HMAC over the payload | **Copy** (v2 plan 4.4, both directions) | The v2 design matches WhatsApp's: a secret in the QR code that the server never sees, a MAC over the approval, and signatures by both sides. |
| 8-character code linking (40 bits, PBKDF2, AES-CTR/GCM) | **Adapt**: keep D7 (CPace PAKE, v3) | WhatsApp's construction isn't a standard PAKE (3.3). |
| Signed device list with domain-separated signatures | **Copy** (v2 4.1) | v2 already signs the list with the account key. |
| **Device list expiry (35 days) and periodic re-signing** | **Add to v2** | Bounds how long a removed device plus a cooperating server can stay "in". Any peer re-signs the list; devices reject a list older than 35 days. |
| Primary phone, 4 companions, 14-day primary rule | **Skip**: peers (D1) | No phone-number identity, and the web app should work without a phone. Cap at **8 devices** to bound fan-out and garbage collection. |
| Signal sessions, Double Ratchet, X3DH, one-time pre-keys | **Skip** | These protect conversations between *different* people. All of one user's devices share the same data and keep it at rest, so per-message forward secrecy protects nothing: a stolen device has the whole ledger anyway. Device-to-device secrets go through `sealTo` (X25519 sealed boxes) in the v2 envelopes. |
| Client fan-out, one ciphertext per device | **Skip**: encrypt each change once with the shared data key | All devices hold the same keyring. WhatsApp's app-state sync also encrypts once under a shared key. Fan-out would multiply relay storage by the number of devices. |
| **History bundle through a blob, deleted after download** | **Copy** (new: needed by relay-only) | It's how a new or long-offline device catches up without a server-side copy. |
| App-state keys shared device to device, rotated on removal and **monthly** | **Copy rotation on removal (v2); add monthly rotation** | Under relay-only, nothing older than 30 days stays on the server, so catch-up re-encryption isn't needed. Devices keep retired key versions for at least 30 days so they can still read kept batches. |
| HMAC'd indexes and random padding | **Later** (hardening) | Hides record kinds and sizes from the server. v2 records keep plaintext ids. Under relay-only, batches can be padded to size buckets cheaply. |
| PatchMAC plus LtHash state digest | **Adapt**: a per-device hash chain over batches now, a state digest later | A relay can drop or reorder batches. Each batch carries its sender's sequence number and the hash of that sender's previous batch, all inside the ciphertext, so receivers detect gaps. An LtHash-style digest stays in hardening (v2 phase 6). |
| Key transparency (AKD) | **Skip** | KT protects lookups of *other people's* keys. Pernce has no contacts, and devices verify each other by QR code and the signed list. |
| Noise transport | **Skip**: TLS plus signed requests (v2 4.3) | The platform provides TLS, and device-signed tokens give the "no auth secrets on the server" property. |
| Encrypted backups in the user's iCloud or Drive | **Copy** | Free storage for us, paid for by the user's existing quota. Section 7.4. |
| 64-digit backup key | **Copy as the existing recovery key** | One secret for the user: the 52-character recovery key opens both sync recovery and backups. |
| Password plus HSM vault plus OPAQUE | **Skip** | It needs an HSM fleet, and even WhatsApp's has been criticised (4.3). Without a rate limiter, a password-protected file in the cloud can be attacked offline. |
| Passkey-protected backups | **Adapt**: PRF output alone, no server key | WhatsApp combines PRF with a `ServerCipherKey`, so that neither the passkey nor the server alone opens a backup. Pernce would have to build an authenticated key service for that. Without it, the passkey and the file sit with the same provider, which 7.4 accepts because passkey stores are end-to-end encrypted, and records as a residual risk. |
| Encapsulation key → backup root key → per-file keys | **Copy** | Lets the protection method change (add a passkey, new recovery key) without re-encrypting the backup. |
| First-party backup storage | **Skip** | It's exactly the cost relay-only avoids. |
| Exclude the app from device-level backups | **Copy as advice, decide per platform** | Today the SQLite database is in the plaintext iOS/Android device backup (unless iCloud Advanced Data Protection is on). |
| Phone-to-phone chat transfer over the local network | **Skip** (covered) | QR linking plus the history blob covers it on every platform, and the data is small. |

## 7. Proposed design for Pernce

This is a sketch for the issues. **The exact formats are now in the v2
plan** (2026-12-11: sections 4.10 batches, 4.11 handoffs, 4.5 list expiry
and monthly rotation, 4.6 recovery, decisions D11 to D16), and where they
differ from this section, the plan is newer. The main differences: handoff
descriptors are sealed under the current data key rather than to the
target's `boxPub` (D15), handoff blobs live in database chunks rather than
R2 (D16), and the batch AAD leaves out the account id, which the data key
already implies.

### 7.1 What the server stores (relay-only)

| Table | Holds | Deleted when |
|---|---|---|
| `sync_accounts` | email (verified), account public key, key version, list version, created, reset time | Account deleted |
| `sync_devices` | the signed list bytes and signature; per device: public keys, name, platform, last seen (written at most daily), push token | Device removed |
| `sync_envelopes` | per device and key version, the two-part envelope (v2 4.1) | Superseded or device removed |
| `sync_transitions` | signed key transitions (v2 4.1) | Start over |
| `sync_batches` | account, server `seq`, key version, sending device, ciphertext (≤ 64 KiB), created | **After 30 days**, whether or not anyone has read it (7.2) |
| `sync_handoffs` | a history snapshot for one device: blob reference, size, SHA-256, expiry | **When the target acknowledges it, or after 7 days** |
| `email_tokens` | as today | Expiry |

There is no `sync_records` table and no per-user quota of stored history.
What's left per user is a handful of rows plus the last 30 days of
changes. The server keeps **no per-device delivery cursor**: each device
stores its own cursor and sends it with every pull, so reads cost no
writes.

### 7.2 A change, end to end

1. A device writes locally (outbox, as today) and, after the debounce,
   posts a **batch**: `seal(dataKey_v, enc("pernce-batch-v1", deviceId,
   deviceSeq, prevBatchHash, records[]), aad = enc(accountId, keyVersion,
   deviceId))`. Each record is the same envelope as today (collection, id,
   HLC, tombstone, payload). It is sealed inside the batch, so the server no
   longer sees ids, HLCs or tombstones.
2. The server stores it under the next account `seq` and sends a silent
   push to the other devices (7.5).
3. Each device pulls batches after its own locally stored cursor, checks
   each sender's hash chain (below), merges with last-writer-wins on HLC
   (unchanged), and advances its local cursor to the highest seq it
   applied. A pull writes nothing on the server.
4. A daily cron deletes batches older than 30 days. **Batches are not
   deleted earlier, even once every device has read them**, because the
   window also covers restores: a device restored from a backup made at
   seq S pulls every batch after S (7.3, 7.4). If batches were deleted on
   acknowledgement, a single-device user's batches would vanish within
   seconds, and losing the phone would lose everything since the last
   backup, however recent. The cost is storage, and 30 days of batches is
   still small next to a full copy (section 8).
5. A device whose cursor is below the oldest batch still kept gets
   `410 cursor_expired` and catches up through a handoff (7.3).

**Hash chains.** Each batch carries, inside the ciphertext, its sender's
`deviceSeq` and the hash of that sender's previous batch. Hashes are over
the batch *plaintext*, so they don't depend on the nonce. A receiver keeps
the latest `(deviceSeq, hash)` per sender and checks each batch against it:

- **It extends the chain** (`deviceSeq` + 1, matching previous hash):
  apply it.
- **It repeats the latest one** (same `deviceSeq`, same hash): skip it.
  This is the normal result of a retry. A sender that didn't get the
  server's answer posts the batch again, and both copies get a `seq`. The
  outbox keeps the sealed batch until the server confirms it, and sends one
  batch at a time, so a retry sends the same plaintext, never a new
  `deviceSeq`, and never lands after a later batch.
- **Anything else** is a gap, a reordering, a fork or a replay by the
  relay. The receiver stops applying at that batch and doesn't advance its
  cursor past it. It retries on the next sync, in case the relay is still
  catching up. If the same gap is still there after a day, the Sync screen
  shows an error, and the device asks a peer for a handoff (7.3), whose
  snapshot and hash-chain map replace its own.

Handoff
snapshots and backups (7.3, 7.4) carry the same per-sender map, taken at
their seq S, so a device that joins from a snapshot or a restore can check
the first batches after S. A sender's chain starts at `deviceSeq` 1 with an
all-zero hash; a sender that is no longer in the device list can send no
new batches, so its chain simply ends.

### 7.3 Catching up: new devices and long-offline ones

As WhatsApp's history sync (3.5):

1. The new device links (QR code, v2 4.4). If its cursor expired, it files
   a **handoff request** instead, which any device answers on its next
   sync, in the background too.
2. A device that holds the data pulls up to the current `seq` S, exports
   its whole state (the same content as a backup, 7.4, including the
   per-sender hash-chain map at S), compresses it, encrypts it under a
   fresh random key, uploads the blob, and seals `{blobRef, sha256, key, S}`
   to the target's `boxPub`.
3. The target downloads it, checks the hash, imports, sets its cursor to S,
   acknowledges (and the server deletes the blob), then pulls batches after
   S. Those batches are still there: S was the newest seq when the
   snapshot was taken, batches live 30 days, and a handoff expires after 7.
4. If no other device answers, the target can **restore from its iCloud or
   Drive backup** (7.4), set its cursor to the seq S recorded in the
   backup, and pull every batch after S. LWW on HLC merges any overlap
   correctly. Because batches are kept for 30 days whatever has read them
   (7.2), **nothing is lost when the backup is younger than 30 days**. When
   it's older, the changes between the backup and the oldest kept batch are
   lost if no device holding them survives, and the UI has to say so
   plainly before restoring.

Blob storage: R2 (free tier: 10 GB stored, free egress), or D1 rows in
chunks if R2 isn't wanted. Snapshots are small: an estimated 1 to 5 MB
compressed for a ledger of 10,000 transactions.

### 7.4 Encrypted backups

**As built (#34, 2026-12-11):** the file format is `core/src/backupFormat.ts`
and the device side `mobile/src/data/encryptedBackup.ts`. The encapsulation
key is sealed to the recovery key's *public* values with the same MAC as
sync recovery (`recoveryPub`, `recoveryAuth`), rather than wrapped by a key
derived from the recovery key, so no device needs the recovery key itself
to make a backup; a device without sync keeps its own values. Content is
compressed with raw DEFLATE (`fflate`) before encryption, kept only when it
helps. The file can be exported and restored by hand (Your data,
M25d/M25e); the iCloud and Drive uploads (#35, #36) build on it. The exact
format and test vectors: `docs/backup-format.md`.

**As built (#35, 2026-12-12):** automatic iCloud backups on iOS, in every
build: `react-native-cloud-storage` into the app's container (`app_data`
scope), two generations rotated by copying the current file to the
previous one before writing, and a small local Expo module
(`mobile/modules/pernce-icloud`) for what the library lacks: iCloud's
upload error (a full iCloud shows only there) and excluding the database
from the device backup. Restore on a fresh install offers the backup before
setup, then (personal build) offers to link sync rather than forcing one
flow. Details: `mobile/README.md`, "Backups".

**As built (#36, 2026-12-12):** Google Drive on Android and the web, in
every build: the app's hidden `appDataFolder` (scope `drive.appdata`,
non-sensitive), through the same library's Drive client, with the same two
generations, schedule and restore. Android signs in with
`@react-native-google-signin/google-signin`. The web signs in by full-page
redirect (OAuth's token flow) rather than Identity Services' popup, because
the app is cross-origin isolated (COOP `same-origin`, for expo-sqlite) and
a popup can't return the token. A browser token lasts an hour, so web
backups run while the app is open and ask again after that. Restore starts
from a "Restore from Google Drive" button, since Drive can't be looked in
before a sign-in. Android's own device backup always leaves the database
out (backup rules, since Android can't toggle it at runtime as iOS can).
Details: `mobile/README.md`, "Backups".

- **Content**: the existing `exportBackup()` JSON (`mobile/src/data/backup.ts`,
  `BACKUP_VERSION` 2), compressed, plus a header. When sync is on, the
  encrypted part also records the sync account id, the last applied `seq`
  S and the per-sender hash-chain map at S (7.2), so a restore knows where
  to resume pulling. The same function feeds handoffs (7.3), so restore,
  handoff and import share one code path.
- **Encryption**: a random **backup root key** encrypts the content with
  chunked XChaCha20-Poly1305 (a STREAM construction with a final-chunk
  flag, so truncation is detected), using `@noble/ciphers`, which runs in
  every build including the store app without libsodium. The root key is
  wrapped by a random **encapsulation key**, which in turn is wrapped by
  each enabled method, all stored in the file header:
  - the **recovery key**: `HKDF(recoveryKey, "pernce-backup-wrap-v1")`.
    It's the same 52-character key as sync recovery, shown once and
    confirmed when backups are turned on;
  - a **passkey**: `HKDF(PRF(credential, salt), "pernce-backup-passkey-v1")`.
- **Passkey trade-off.** Without WhatsApp's `ServerCipherKey`, the passkey
  and the backup file sit with the same provider: iCloud Keychain and
  iCloud Drive, or Google Password Manager and Drive. That's acceptable
  because the passkey store is end-to-end encrypted and the file store
  isn't relied on: Apple or Google alone can read the file but not the
  passkey (iCloud Keychain is end-to-end encrypted even without Advanced
  Data Protection; Google Password Manager passkeys are end-to-end
  encrypted under the screen lock or a Password Manager PIN). An account
  thief needs the account **and** a trusted device's passcode or that PIN
  to join the passkey store. Against that attacker, the server key adds a
  third factor, but Pernce would have to build an authenticated key
  service to hold it, and in a relay-only design the attacker with a
  trusted device usually holds the app's data already. Decision: passkey
  alone, with this residual risk written in the user-facing backup help.
  Users who want more turn the passkey off and keep only the recovery key.
- **No password option** (section 4.3).
- **Where it goes**:
  - iOS: the app's **iCloud Drive container** (`react-native-cloud-storage`,
    with an Expo config plugin);
  - Android: **Google Drive `appDataFolder`**, scope `drive.appdata`,
    which Google lists as *non-sensitive*, so it needs only basic OAuth
    verification. Sign-in is through `@react-native-google-signin`;
  - Web: the same Drive `appDataFolder` through Google Identity Services in
    the browser, **and** an encrypted file to download or upload on every
    platform. iCloud has no practical web API for this, so web users on
    Apple devices use the file or Drive.
- **When**: after changes, at most daily, on app background and in the
  background task, plus "Back up now". It keeps **two generations**:
  `pernce-backup.bin` and `pernce-backup.prev.bin`, writing the new file
  then rotating, so a failed write never leaves zero good backups.
- **Restore**: on a fresh install with no local data, look for a backup
  and ask for the passkey or recovery key. If the backup records a sync
  account, restore and sync are **one flow**, not an offer for later: the
  app links to a surviving device (QR code), or else recovers the sync
  account with email and the recovery key (7.7), then pulls every batch
  after the backup's `seq` (7.3). If the user skips this step, the app says
  plainly that changes made on other devices after the backup will be lost
  once the 30-day window passes. If the backup has no sync account, it
  just imports.
- **The existing backup reminder** (`backupReminder.ts`) counts a cloud
  backup as a backup.
- **Device-level backups**: decide per platform whether to exclude the
  database from iOS and Android OS backups once encrypted backups are on,
  as WhatsApp advises. **iOS, decided (#35):** excluded while automatic
  backups are on, included again when they're turned off. Android is for
  #36.

### 7.5 Fewer requests: wake-ups instead of fast polling

The 5-second foreground poll (`pollDelay`) was sized for one user. On the
free plan, with 100,000 requests a day for **all** users, it allows about
140 device-hours a day (`docs/web-deployment.md`). Proposal:

- After a batch is stored, the server sends a **silent push** through
  Expo's push service (free) to the account's other devices, which then
  sync.
- Sync on open, on foreground, after an edit (debounced) and on push, with
  a foreground poll of 60 s as a fallback. The web app, which has no push,
  polls every 60 s only while visible.
- **Silent push is best-effort.** iOS throttles background pushes
  (`content-available`) at its own discretion and doesn't deliver them to
  an app the user has force-quit; Android may defer them under Doze. Push
  shortens the delay when it works, and correctness never depends on it.
- Rough estimate: 20 to 40 requests per active device per day, so about
  2,500 to 5,000 active devices a day within the free plan's request limit.
  If push is mostly not delivered, the foreground poll dominates: a device
  open 30 minutes a day polls 30 times, which stays inside that range.
  Measure after deploying.

### 7.6 Authentication without scrypt

v2's device-signed tokens (Ed25519) replace the password. That removes the
four scrypt endpoints that don't fit the free plan's 10 ms of CPU
(`docs/web-deployment.md`). Workers support Ed25519 in WebCrypto, which is
far faster than pure JavaScript. Sign-ins then cost one signature
verification.

### 7.7 Recovery and start over under relay-only

- **Every device lost, backup available**: restore the backup (passkey or
  recovery key) to get the data back, then recover the sync account with
  email plus the recovery key (v2 4.6). There's nothing to "pull
  everything" from: `recover/pull` goes away, and the recovered device
  becomes the source for handoffs. The recovered keyring must include
  every key version still used by a kept batch (up to 30 days back, so up
  to two versions with monthly rotation, more after device removals),
  otherwise the batches after the backup's seq can't be decrypted.
- **Every device lost, no backup**: the data is gone. The server never had
  it. Turning on sync should strongly prompt the user to turn on backups
  too.
- **Start over** (v2 4.7) only wipes batches, handoffs and devices. The
  cancellable delay (D6) is still needed before public launch, because
  email control still lets someone log out every device.

## 8. Hosting budget on Cloudflare's free plan

The figures for D1, R2 and Durable Objects are from memory and may have
changed. Check the limits pages listed in section 1 when implementing.
The Workers figures come from `docs/web-deployment.md` (read 2026-11-18).

| Resource (free plan) | Limit | Relay-only use | Full-copy use (today's design) |
|---|---|---|---|
| Worker requests | 100,000/day | ~20–40 per active device per day (7.5) | Same, plus fast polling |
| Worker CPU | 10 ms/request | Ed25519 verify, batch insert: fits | scrypt endpoints don't fit |
| D1 storage | 5 GB/account, 500 MB/database | 30 days of batches: ~50 KB–1 MB per user (3–10 batches a day of ~0.5–3 KB) → roughly 500–10,000 users per 500 MB database | 1–10 MB per user → 50–500 users per database |
| D1 rows written | ~100,000/day (index updates count too) | ~6 per batch: insert plus 2 index entries, and the same again when the cron deletes it. Pulls write nothing (7.1). ~30 per device sending 5 batches a day | 1 per record plus indexes |
| D1 rows read | ~5M/day | Pulls read only new batches by `(account, seq)` index: small | Same |
| R2 (handoffs) | ~10 GB, ~1M writes/month | Short-lived, a few MB each | Not used |
| Expo push | Free | One call per batch | — |
| Email (SMTP) | Provider's free tier | Sign-up, recovery, notices | Same |

Two daily limits bind at about the same point: **requests** (2,500 to
5,000 active devices, 7.5) and **D1 rows written** (100,000 / ~30 ≈ 3,300
devices that each send 5 batches a day). Storage binds later, except in
the worst case (1 MB per user against the 5 GB account limit, about 5,000
users), where it binds at about the same point. Relay-only
mainly removes the per-user history quota and keeps storage per user
roughly flat as a ledger grows. Ways to push the write ceiling out, in
order of cost:

1. Don't write on reads: no server-side cursors, `last seen` at most
   daily (already in 7.1).
2. A longer client debounce (for example 10 s instead of 2 s), so a burst
   of edits becomes one batch.
3. Drop the `created` index: the cron deletes by `seq` range, using a tiny
   table that records the first `seq` of each day (one write a day). That
   takes a batch from ~6 rows written to ~4.

The fallback, if Pernce outgrows the free plan, is Workers Paid at about
$5 a month (10M requests, 50M D1 rows written). It's worth writing down as
the known cliff.

## 9. Open questions and risks

1. **Relay-only loses data that a full copy would keep.** A user with one
   device and no backup who loses the phone loses everything, as on
   WhatsApp without a backup. With a backup, nothing is lost as long as the
   backup is younger than the 30-day batch window (7.3). A device away
   longer than 30 days needs a peer or a backup. Mitigation: prompt for
   backups when sync is turned on, show backup status on the Sync screen,
   and keep the 30-day window configurable. *Possible later step:* a small compacted snapshot per
   user, as WhatsApp's Base Roller does for app state, if handoffs prove
   unreliable.
2. **Concurrent handoff and edits**: the snapshot is taken at a known
   `seq` S, and later batches are pulled after S. Every batch must be
   idempotent under LWW, which it already is.
3. **Dead devices**: garbage collection is a plain 30-day TTL, so a device
   that is linked but never returns holds nothing back. v2's decision D4
   (no automatic removal; email after 90 idle days) still applies to the
   device list.
4. **Withheld batches**: the hash chains (7.2) detect a missing or
   reordered batch only once a later batch from the same sender arrives.
   A relay that holds back a sender's newest batches goes unnoticed until
   that sender writes again. A state digest (hardening, v2 phase 6) or
   peers comparing their latest `deviceSeq` per sender when they meet in a
   handoff would close it; until then it's an accepted risk.
5. **Google OAuth app**: a Google Cloud project with a consent screen
   (Pernce branding, privacy policy URL) for Android and web. Owner
   action.
6. **Passkey prerequisites**: associated domains (`apple-app-site-association`
   and `assetlinks.json` served from pernce.com), iOS 18+ or Android 14+ for
   PRF, and a recovery-key fallback everywhere.
7. **Privacy policy**: new processors appear: Cloudflare (sync relay),
   Apple or Google (backups), Expo (push). `web/site/privacy.html` has to
   say so before sync goes public.
8. **Metadata**: batch sizes, timing, device count and push tokens are
   visible to the server. Padding batches to size buckets is cheap and
   comes with hardening.
