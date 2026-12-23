# Sync design

Pernce's optional sync is end-to-end encrypted and free. Devices are
**linked**, not signed in: there is no password. The server is a **relay**:
it keeps sealed batches of changes for 30 days, the signed list of an
account's devices, and public keys, and it can read none of the data. This
page says how it works today; the detailed design, with every format and
decision, is [sync-v2-plan.md](sync-v2-plan.md).

Where the code is:

- formats, checks and test vectors: `core/src/syncKeys.ts`,
  `core/src/syncBatch.ts`, `core/src/syncWire.ts` (HTTP shapes),
  `core/src/enc.ts`, `core/src/ed25519Checks.ts`;
- the server: `web/src/sync/`, `web/src/routes/sync.ts`;
- the client: `mobile/src/sync/v2/` and `mobile/src/sync/keys.ts`, wired in
  by `mobile/src/lib/syncV2.ts` (device keys: the keychain on phones,
  non-extractable WebCrypto keys in IndexedDB on the web,
  `mobile/src/lib/webDeviceKeys.ts`).

Sync is in every build (#38). New sign-ins start with
<https://api.pernce.com> (the API Worker) unless the build sets `SYNC_URL`.
See `mobile/README.md`, "Sync".

## Keys

- **Each device** has its own keys, made on the device: Ed25519 to sign
  (it authenticates by signing a timestamp for a 15-minute token), X25519
  to receive keys, and on phones a separate **admin key** that the OS
  releases only after Face ID, fingerprint or the passcode.
- **The account** has a **keyring** of data keys (one per key version) and
  an Ed25519 **account key** per version. Every device holds the keyring
  in a bundle sealed at rest; the account key's seed reaches a device only
  sealed to its admin key, so approving, logging out, rotating and making
  a new recovery key need the phone's unlock. The web has no unlock: its
  admin key is its box key.
- **The device list** is signed by the account key and versioned. The
  server accepts a new list only if it is signed and differs from the
  current one only as that request allows (add the requested device, remove
  devices, rotate). Lists expire after 35 days; only renewing the keys,
  which signs a fresh one, may start from an expired list.
- **Rotation** makes a new data key and account key, signed over by the old
  one (a key transition), after a device is removed and every month. Old
  data keys stay in the keyring; nothing is re-encrypted. Each rotation
  fixes a cutoff: records under older keys must be dated before it.
- **The recovery key** (52 characters, shown once, never stored) opens a
  copy of the bundle and account key the server keeps. It's needed if every
  device is lost, and to add a browser without a phone (below).

## Linking a device

The new device and a linked one exchange a QR code holding a one-time
32-byte secret the server never sees. Whichever device has a camera scans:
a phone scans a browser's code, or a new phone scans a browser that offers
one (then both show a 6-digit matching code). The linked device approves
(behind the phone's unlock), adds the new device to the signed list and
seals the keys to it; MACs keyed by the QR secret stop the server from
swapping either side. The new device asks "Join the account of …?" before
it uploads anything, then gets the history from a **handoff**: a snapshot
the approving device seals and uploads in chunks.

**Without a phone** (#77): a browser can't scan, so two browsers can't link
by QR code. The second one joins with an email code and the recovery key
instead ("Use your recovery key", web only). This is recovery with the other
devices kept, which is the default here. It gets the relay's last 30 days at
once. If the relay has already deleted anything, it asks for a handoff and
shows "Waiting for older history" until another device opens Pernce and
answers, or until no other device is linked.

## Changes: batches through the relay

A device gathers its changed rows (the outbox: rows stamped with its own
HLC since its push mark), encodes them as records inside a **batch**, seals
the batch under the current data key, and posts it. The server numbers
batches with the account's `seq`; devices pull after their own cursor
(pulls write nothing on the server). Inside each batch, the sender's
`deviceSeq` and the hash of its previous batch form a **hash chain**, so a
relay that drops, reorders or replays batches is noticed. Records merge by
last writer wins on the HLC, with deterministic collision rules
(`mobile/src/sync/merge.ts`); records that break a rule here wait in a
quarantine and are retried.

Batches are deleted after 30 days. A device away longer gets
`cursor_expired` and catches up through a handoff from another device.

## Recovery and start over

- **Recover** (every device lost): email code plus recovery key; by default
  every other device is logged out and the keys rotate. Only the last 30
  days of changes come back from the relay; older ones are in backups, or,
  if the other devices were kept, come from one of them in a handoff.
- **Start over** (devices and recovery key lost): email code only; erases
  the relay copy and logs out every device, which then show "The cloud copy
  was reset". Where the server sets `SYNC_START_OVER_DELAY_MS` (72 hours
  on the public relay) it is only scheduled: every linked device shows it
  and can cancel it, and the requesting device finishes it once the delay
  has passed (or the daily cron does). The personal instance runs it at
  once. Details: plan, 4.7 and D6.

## What the server sees, and what it can't do

It sees email addresses, device names and platforms (in the signed list),
public keys, when devices are active, and the size and timing of batches.
It can't read any data or record ids, add a device, keep a removed one
past a rotation, hand a device keys it made itself, or change a record,
tombstone or HLC. It can withhold or delete things, and, together with a
removed device, fork the key chain for devices that were offline during
the removal: devices sign head reports and compare them, and stop syncing
in "Sync is paused" when one disagrees. Dropping, holding back or adding
batches for some devices only is caught too (#40, plan 4.12): each device
keeps a digest of the synced data the relay carried, signs it with its
position in its head report, and compares it with the others' on every
sync; a device whose data differs re-syncs from another device. Each key
renewal commits to that digest, so a batch dropped across a renewal, or
one added under an old key afterwards, stops sync in "Sync is paused".
The full threat model is in the plan, 4.9.

## Limits

8 devices per account; batches up to 64 KiB of ciphertext and 200 records;
64 MiB of kept batches and handoffs per account (`SYNC_QUOTA_BYTES`);
handoffs up to 16 MiB in 512 KiB chunks, compressed (30,000 transactions
with short notes took 3 MiB), and up to 128 MiB decompressed; link codes expire after 3
minutes. Rate limits (sign-up, recovery, linking, tokens) are in memory
per instance; a Cloudflare rule goes in front before the public Worker.

## History

Sync v1 used a shared password (Argon2id-derived keys) and a server that
kept every record. It was replaced by v2 in December 2026; upgrading
devices forget their v1 state and queue every local row for the v2 account
they link to ([sync-v2-plan.md](sync-v2-plan.md), section 8).
