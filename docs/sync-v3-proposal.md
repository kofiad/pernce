# Proposal: sign in and everything is there

Status: **proposed 2026-12-13, not decided.** Nothing here is built, and
[roadmap.md](roadmap.md) still decides what goes ahead. Accepting this
changes one of its entries (section 8). Section numbers such as "plan 4.6"
are those of [sync-v2-plan.md](sync-v2-plan.md).

## 1. Summary

Sync v2 follows WhatsApp: the server relays sealed changes for 30 days, and
history lives on the devices. Three things about it are uncomfortable:
adding a device takes several steps, a new device can be left waiting for
history, and there is a lot of machinery.

Telegram feels better because you sign in and everything is there. It can do
that because its servers hold both the chats and the keys to them. Pernce
can have most of that feel without giving the server any key:

1. **A snapshot on the server.** Each account keeps one encrypted copy of
   its full synced state, replaced from time to time. A new device
   downloads it and needs no other device to be online.
2. **Passkey sign-in.** The account's keys are also sealed to a passkey. A
   new device signs in with an email code and Face ID, fingerprint or the
   device's PIN. The recovery key and QR linking stay.

**Recommendation:** build the snapshot first, because it is useful by
itself. Test passkeys on real devices before building the second part. Keep
#78 (typed codes) paused until that test is done.

What this doesn't do: make sync simple. Signed device lists, key rotation,
hash chains and the state digest all stay, because they are there so that
nobody has to trust the server.

## 2. What is wrong today

| Problem | Cause |
|---|---|
| A new browser can show "Waiting for older history" until another device opens Pernce. | The relay deletes batches after 30 days. Older history needs a handoff from a device (plan 4.11). |
| A device away for over 30 days can't catch up alone. | Same. |
| After losing every device, sync returns only the last 30 days. | Same. The rest must come from a backup, if there is one. |
| Two browsers can't link directly. | Neither can scan a QR code. Today the second one needs the 52-character recovery key (#77). |
| **A ledger above about 25,000 transactions can't be handed off at all.** | A snapshot isn't compressed, and its padded size jumps from 16 to 32 MiB there. The limit is 16 MiB (`handoffBytes`). |

The last one is a fault in the current design, found while measuring sizes
for this proposal. From reading the code, `answerHandoff` throws, and it runs
before the outbox is pushed, so the answering device's own sync would fail
too. This hasn't been reproduced in a running app. **It needs a fix even if
this proposal is rejected**; compressing the snapshot (section 4) is enough.

## 3. Options

| | A. Today, plus #78 | B. Snapshot only | C. Snapshot and passkey | D. Telegram's model |
|---|---|---|---|---|
| Server can read the data | No | No | No | **Yes** |
| New device gets everything with no other device online | No | Yes, with the recovery key | Yes, with a passkey or the recovery key | Yes |
| Device away for over 30 days | Needs another device or a backup | Catches up alone | Catches up alone | Catches up alone |
| Every device lost | Last 30 days, plus a backup | Everything synced, with the recovery key | Everything synced, with either | Everything |
| Two browsers | Typed code | Recovery key, full history at once | Passkey where it works, else recovery key | Sign in |
| Server storage | Flat, per user | Grows with the ledger | Grows with the ledger | Grows with the ledger |
| New cryptography | CPace | None | None (passkey derivation exists, #37) | – |

**D is ruled out.** It would put every user's finances within reach of
whoever runs, breaches or can legally compel the server. Telegram's own
end-to-end encrypted "secret chats" show the trade: by its FAQ they are tied
to one device and aren't in its cloud.

B is a complete step on the way to C, so choosing C doesn't commit to
passkeys up front.

## 4. Part 1: the snapshot

### What it holds

The content is today's handoff snapshot (`pernce-snapshot-v2`: records, chain
map and stream state at a relay position `S`), with three changes:

- **Compressed** with raw DEFLATE before sealing, using `fflate` as backups
  do.
- **Padded more finely.** Power-of-two padding can double the size. Steps of
  at most 12% still hide small changes.
- **For the account, not one device.** The descriptor has no target. It is
  sealed under the current data key and names the source device, `S`, the
  state digest at `S`, and the blob's size, hash and key.

Sealing under the current data key keeps D15's rule: the server can't make a
snapshot, and neither can a removed device once keys have rotated.

### When it is written

Any device that has caught up and knows its stream state may replace it,
after a sync, when there are enough new batches since the last one (proposed:
100 batches or 256 KiB), or when it is 14 days old and something changed.
Rules:

- The upload names the `S` it replaces. If another device got there first,
  the server refuses it.
- The old snapshot stays until the new one is complete.
- `S` can only go up, except after a start over.

### When batches are deleted

A batch is deleted once it is over 30 days old **and** covered by the
snapshot. So the snapshot plus the kept batches always add up to the full
history, and `cursor_expired` means "load the snapshot", never "wait for
another device".

The kept batches still count towards the account's quota. An account that
has no snapshot yet follows today's rule (30 days), so a device that never
uploads one can't fill the server.

### When keys rotate

- **Monthly rotation:** the rotating device re-seals only the small
  descriptor under the new key, in the same `/rotate` request. Nothing is
  uploaded again.
- **After a removal:** the removed device knew the old snapshot's key and may
  have written that snapshot itself. The rotating device therefore uploads a
  fresh one. Until it finishes, the server doesn't offer the old one, and
  keeps the batches.

### How a new device checks it

1. The descriptor opens under the current data key, and the blob matches its
   hash and size.
2. The stream state in it adds up to the digest named in the descriptor.
3. `S` is at or above the server's `pruned_seq`. Then it pulls the batches
   after `S`, with the usual chain checks.
4. Its digest agrees with the other devices' head reports at the same
   position, as today (plan 4.12).

A device that re-syncs because its state **diverged** must not load a
snapshot it wrote itself. If the current one is its own, it asks another
device to write a new one. This is the one case that still needs a peer.

### What it costs

Measured with the real encoders on made-up transactions with short notes, so
treat the numbers as a guide:

| Transactions | Today's handoff (padded) | Compressed |
|---|---|---|
| 1,000 | 1 MiB | 0.14 MB |
| 5,000 | 4 MiB | 0.67 MB |
| 10,000 | 8 MiB | 1.35 MB |
| 30,000 | 32 MiB, over the limit | 4.03 MB |

About half the compressed size is the stream state's hashes. Most could be
recomputed from the records, so there is room to shrink it later.

Accounts that fit on Cloudflare's free plan, counting snapshots only (no
padding, batches or other tables):

| Every account has | D1, one 500 MB database (base64) | R2, 10 GB |
|---|---|---|
| 1,000 transactions | about 2,700 | about 73,000 |
| 5,000 | about 550 | about 14,800 |
| 10,000 | about 280 | about 7,400 |

With R2, requests and D1 writes still run out first, at roughly 2,500 to
5,000 active devices a day ([web-deployment.md](web-deployment.md)). With D1
alone, storage becomes the limit. So:

- put the blobs behind a small storage interface;
- use **R2 on Cloudflare** and database chunks on the personal instance.

This reverses D16, which avoided R2 to keep both hosts the same. R2's free
tier is 10 GB, 1 million writes and 10 million reads a month. Whether turning
it on needs a payment card isn't stated on its pricing page and must be
checked first.

Not measured yet: how long compressing and sealing a large ledger takes on a
real phone.

## 5. Part 2: passkey sign-in

### What the user sees

On a new device: **Sign in** → email → the emailed code → Face ID,
fingerprint or PIN → "Join the account of …?" → everything is there. Other
devices stay linked, and the owner gets the usual notice email.

### How it works

This is the existing "Use your recovery key" route (plan 4.6, #77) with a
second way to open the keys:

- The server keeps one more wrap per passkey, beside `wrappedRecovery`: the
  account's bundle and signing seed, sealed to a key derived from the
  passkey's PRF output. The derivation is the one backups use (#37), with its
  own labels.
- `/recover/confirm` returns the passkey wraps too, after the email code.
  `/recover/finish` doesn't change.
- The bundle carries each passkey's public values, as it carries the recovery
  key's, so a rotation can re-seal without a prompt. This is a new bundle
  version.
- At most three passkeys per account, for people who use both Apple and
  Google.

**The recovery key stays mandatory.** A passkey can be lost with its Apple or
Google account. A co-editor of the WebAuthn spec is reported as warning
against PRF as the only way to open encrypted data, for that reason.

### Where it works

From one vendor's tests, updated September 2026
([Corbado](https://www.corbado.com/blog/passkeys-prf-webauthn)). Sources
disagree on parts of this, so it is a list of things to test, not a promise:

| Case | Reported |
|---|---|
| iCloud Keychain, Google Password Manager, 1Password | Works |
| Windows Hello | Works after a February 2026 Windows update |
| Bitwarden | Depends on the platform |
| Dashlane, NordPass | Doesn't work |
| Phone's passkey used on a computer by QR code | Marked as working in current browsers, with no test method given. Our exact cases (iPhone with Chrome on Windows) weren't covered by any source read. |
| iPhone on iOS 18.0 to 18.3 as that phone | Reported data-loss bug, fixed in 18.4 |

The app already hides passkeys where the platform doesn't report support.
It allows iOS 18.0 and later (`mobile/src/lib/passkeys.ts`); if the bug is
confirmed, that should become 18.4 for backups as well.

### Is #78 still needed?

Probably not, but that isn't certain. With the snapshot, a second browser
that uses the recovery key gets full history at once, so #78 would only save
typing or pasting the key. With a passkey it saves nothing. It still helps
someone with two browsers, no working passkey and no recovery key at hand.
Decide after the device tests.

## 6. What changes for security

Unchanged: the server sees ciphertext, sizes and times, and can't add a
device, read data or forge records.

| Change | Effect |
|---|---|
| Full history stays on the server, encrypted, for the life of the account. | A key that leaks later opens everything, not the last 30 days. The same goes for an attack on X25519, which protects the sealed keys, by a future quantum computer. |
| Email plus recovery key gives full history. | Today it gives 30 days, plus the power to log everyone out. |
| Email plus passkey adds a device with no approval from an existing one. | Whoever controls the mailbox and the Apple or Google account gets in. A notice email goes out. |
| **A stolen, unlocked phone often holds both** the mailbox and the passkey. | Removing the phone must also delete passkey sign-in, or the thief could sign straight back in. So **removing a device drops every passkey wrap by default**, and the user sets it up again. |
| A removed device knows the passkey's public values. | With the server's help it could forge a wrap, as with the recovery key (plan 4.6). Dropping the wraps closes this too. |
| The server could show an old snapshot. | Other devices' head reports expose it. If every device is lost there is nobody to compare with, so a server could restore an older state unnoticed. Today's recovery has the same gap. |

On the good side, losing every device no longer loses history older than 30
days for someone who skipped backups. Backups stay worthwhile: they are the
only copy the server can't delete.

## 7. What gets removed, and what it takes

Removed or simplified:

- targeted handoffs, with their claim, expiry and polling;
- "Waiting for older history" and its rules, including devices that all wait
  for each other;
- devices that joined without knowing the stream state, a special case in the
  digest checks;
- #78, if the tests go well.

Added: the snapshot's write, prune and rotation rules, R2, a bundle version,
passkey wraps and their screens. **Expect about the same amount of code
overall.** The gain is fewer states a user can get stuck in.

| Step | Work | Done when |
|---|---|---|
| 0 | Compress handoffs, or otherwise fix the 25,000-transaction limit. | A 30,000-transaction ledger hands off in a test. |
| 1 | Snapshot: formats and vectors in core, storage interface, server rules, client. | With every other device offline, a new device gets full history; a 60-day-old device catches up alone; a forged, stale or removed device's snapshot is refused. Passes on libSQL and D1. |
| 2 | Remove handoffs and the waiting states. | Diverged devices still converge. |
| 3 | Test passkeys on real devices: iPhone, Android, Mac, Windows; the same and different ecosystems; the QR route. | The table in section 5 has our own results. |
| 4 | Passkey sign-in. Design frames first. | Sign-in works wherever step 3 passed, and removing a device ends it. |
| 5 | Decide #78. Update the docs and the claims on pernce.com. | Docs match the code. |

**Timing.** Do steps 0 to 2 before sync has public users. Step 1 can be added
to existing accounts: the first caught-up device writes a snapshot. Step 4
changes the bundle, which older apps couldn't read.

**Text that would become wrong:** the roadmap, `docs/sync.md`, the v2 plan,
`docs/backup-format.md` ("the only copy that survives"), `CLAUDE.md`,
`mobile/README.md`, the sync screens, and the site's privacy page and landing
page, which must say that an encrypted copy is kept until the account is
deleted.

## 8. Decisions needed

| # | Question | Recommendation |
|---|---|---|
| P1 | Keep an encrypted full copy on the server? This reverses D11 and the roadmap's "Full history stored on the server: not planned". | Yes |
| P2 | Where do the blobs live on Cloudflare? Reverses D16. | R2, if it needs no card; otherwise D1 with a lower user cap |
| P3 | Add passkey sign-in? This extends D2 (recovery key only). | Yes, if step 3 passes |
| P4 | Does a passkey sign-in still need the email code? | Yes. It is the second factor and needs no new server code. |
| P5 | Does removing a device end passkey sign-in? | Yes, by default |
| P6 | What happens to #78? | Keep it paused until step 3 |

## 9. Sources

- Sizes: measured 2026-12-13 with `encodeRecord`, `encodeStateEntry` and
  `encodeSnapshot` from `core/src/`, and `fflate`.
- Cloudflare limits, read 2026-12-13:
  [D1 limits](https://developers.cloudflare.com/d1/platform/limits/),
  [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/),
  [R2 pricing](https://developers.cloudflare.com/r2/pricing/).
- Passkeys: [Corbado's PRF support tables](https://www.corbado.com/blog/passkeys-prf-webauthn),
  [MDN on WebAuthn extensions](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API/WebAuthn_extensions),
  and a [second-hand account of the spec co-editor's warning](https://lilting.ch/en/articles/passkeys-prf-extension-encryption-risk).
- Telegram: [FAQ](https://telegram.org/faq),
  [technical FAQ](https://core.telegram.org/techfaq) and
  [end-to-end encryption FAQ](https://tsf.telegram.org/manuals/e2ee-simple),
  read through search extracts, not in full.
