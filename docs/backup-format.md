# Encrypted backup file format (`.pernce`)

The format of a Pernce encrypted backup, and fixed test vectors for it.
Reference implementation: `core/src/backupFormat.ts` (bytes, header, AEAD)
and `mobile/src/data/encryptedBackup.ts` (sealing, compression). Issues #34
and #37 (passkeys); background in `docs/whatsapp-research.md` §4, §6 and
§7.4.

The server never holds a user's history (sync is a relay that keeps sealed
batches for 30 days), so an encrypted backup is the only copy that survives
losing every device. The file opens with the recovery key alone, or with
a passkey when one was added.

## Layout

```
file   = MAGIC (8 bytes, "PERNCEBK")
      || u32be header length
      || header
      || chunk_0 || chunk_1 || … || chunk_{n-1}

header = enc("pernce-backup-v1",
             version,            // u64, currently 1
             fileId,             // 16 bytes
             createdAt,          // u64 ms since the epoch
             chunkSize,          // u64 plaintext bytes per chunk (65536)
             chunks,             // u64 = max(1, ceil(size / chunkSize))
             size,               // u64 plaintext content bytes
             noncePrefix,        // 16 bytes
             rootWrapped,        // encapsulation key -> root key
             m,                  // u64 number of methods
             kind_0, wrapped_0,  // one per method ("recovery", "passkey")
             …)

chunk_i = XChaCha20-Poly1305(rootKey,
             noncePrefix || u64be(i),       // 24-byte nonce
             plaintext_i,
             chunkAad(fileId, i, final, SHA-256(header)))
```

`enc(...)` is core's one length-prefixed encoding (`core/src/enc.ts`): a
label, then each field as `u32be length || bytes`; integers are u64be,
strings UTF-8/NFC, absent is a zero-length field. The AADs are
`backupRootAad`, `backupEncapsAad` and `backupChunkAad` in
`core/src/backupFormat.ts`.

Every chunk but the last carries `chunkSize` bytes of plaintext; the last
sets `final = true`. Because the final flag and the chunk index are bound
into each chunk's AAD, a file that is cut short, has chunks reordered, or
has its header altered fails to open.

### Key hierarchy

- A random **root key** (32 bytes) encrypts the content.
- A random **encapsulation key** (32 bytes) wraps the root key:
  `rootWrapped = sealWithKey(encaps, root, backupRootAad(fileId))`.
- Each **method** wraps the encapsulation key, so adding or removing a way
  to open the file only rewrites the header, never the content:
  - `recovery`: `wrapped = wrapRecovery(recoveryAuth, sealTo(recoveryPub,
    encaps, backupEncapsAad(fileId)))` — the same recovery key as sync
    (`core/src/syncKeys.ts`), so one key opens both. A device without sync
    keeps its own `recoveryPub`/`recoveryAuth`.
  - `passkey` (#37), written when the device has a passkey for backups:

    ```
    wrapped = enc("pernce-backup-passkey-v1",
                  credentialId,   // the WebAuthn credential's raw id
                  prfSalt,        // 32 bytes, chosen when the passkey was added
                  c || HMAC-SHA256(auth, c))
    c       = sealTo(passkeyPub, encaps, backupEncapsAad(fileId))
    ```

    From the passkey's WebAuthn PRF output `prf` (32 bytes, `prf.results.first`
    for `eval.first = prfSalt`):
    `k = HKDF-SHA256(prf, salt = "", info = "pernce-backup-passkey-v1", 32)`,
    then `boxSecret = HKDF(k, "", "pernce-backup-passkey-box-v1", 32)` (the
    X25519 secret whose public key is `passkeyPub`) and
    `auth = HKDF(k, "", "pernce-backup-passkey-auth-v1", 32)`
    (`backupPasskeyDerivations`). PRF output alone, no server-held key
    (unlike WhatsApp; research §6). A device keeps `credentialId`, `prfSalt`,
    `passkeyPub` and `auth`, never the PRF output, so it can seal new backups
    without the passkey; opening runs PRF again. The MAC is checked before
    anything is opened, as for the recovery method.

## Content and compression

The content is `enc("pernce-backup-content-v1", compression, json,
syncMeta, recovery)`:

- `compression`: `"none"` or `"deflate-raw"` (raw DEFLATE, no zlib/gzip
  header). The device compresses and decompresses with `fflate`
  (`deflateSync`/`inflateSync`), which is pure TypeScript and runs on
  Hermes, in browsers and in the store build with no native module. Core
  only records which was used, so core keeps no compressor dependency.
  The builder keeps the compressed form only when it is smaller, so tiny or
  incompressible content is stored as `"none"`.
- `json`: the app's export (`mobile/src/data/backup.ts`, `exportBackup()`,
  `BACKUP_VERSION` 2), serialized and then compressed as `compression`
  says.
- `syncMeta`: the sync position (uncompressed) or absent.
- `recovery`: `enc("pernce-backup-recovery-v1", recoveryPub, recoveryAuth)`,
  the recovery key's public values the file is sealed to, or absent. A
  device restored with a passkey never sees the recovery key; it takes
  these instead, so its own backups still open with the same recovery key.
  Content written before this field existed ends after `syncMeta`; it
  parses as `recovery` absent.

The **file version stays 1**: no released build has written a backup yet
(see `CHANGELOG.md`), so compression, the `recovery` field and the
`passkey` method were added inside version 1 rather than bumping it. A reader that meets an unknown `compression` value rejects the
file.

## Test vectors

Pinned in `mobile/src/data/encryptedBackup.test.ts`. They guard the file
format, the AEAD, the recovery wrap and the compressor's output against
accidental change.

### File vector

Fixed inputs:

- **recovery key**: 32 bytes, every byte `0x42`.
- **random source**: a counter — each request for *k* bytes returns the
  next *k* bytes of `00 01 02 03 …` (mod 256), starting at 0. This fixes,
  in order, `fileId`, `root`, `encaps`, `noncePrefix`, the nonce of
  `rootWrapped`, and the ephemeral key and nonce inside the recovery seal.
- **createdAt**: `1765000000000`.
- **content**: `encodeBackupContent({ compression: "none",
  json: utf8('{"v":2}'), syncMeta: utf8('{"cursor":7}'), recovery: null })`.

Expected file (hex):

```
5045524e4345424b00000168000000107065726e63652d6261636b75702d7631000000080000
00000000000100000010000102030405060708090a0b0c0d0e0f000000080000019af232b200
0000000800000000000100000000000800000000000000010000000800000000000000430000
0010505152535455565758595a5b5c5d5e5f00000048606162636465666768696a6b6c6d6e6f
7071727374757677cbcbea0e2ec8e9b68ccc4c679e93ce26cd79022d90c77126a0833d16f56a
271e922710bb0f19a58fc50c97aeaf6919b7000000080000000000000001000000087265636f
76657279000000887ea13ddfcbacd8a13542dece890886486fb8024d0d3cc7f95ed8bb4efad6
6b7398999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaff9d68fc623bdb47dc809fe93
cb00d5d2ffbb9625be50575d2ea96c71ada4c038cadd397e3259d486d7331571b9474c92a019
35874342095872f3f08615025ec4317b864aa7734b274dbba04f479f924ea1b2d36b4941b2ab
03374cdc231b8495ba91dd3b226ab5b3277bde38fa2f6b2ce5377ea64c73e33b21976c821c12
8b4c648c18238721f6a840b2a449de23de450776167d151e00c982d780cd933a9635d57d1c
```

(The test holds the canonical value as one unbroken string; the wrapping
here is only for the page.)

### Passkey vector

The file vector's inputs (the same recovery key, counter and
`createdAt`), plus a passkey. The counter then also fixes the passkey
seal's ephemeral key and nonce, after the recovery seal's:

- **credentialId**: 16 bytes, every byte `0xc1`.
- **prfSalt**: 32 bytes, every byte `0x5a`.
- **PRF output**: 32 bytes, every byte `0x50`.
- **content**: `encodeBackupContent({ compression: "none",
  json: utf8('{"v":2}'), syncMeta: null, recovery: { pub: recoveryPub,
  auth: recoveryAuth } })` for that recovery key.

`passkeyPub` (hex):

```
4d164ac38d0a000a98e40b23b67fdd9cd96ed4b0ae081d0238beb881578f6130
```

Expected file (hex), with the `recovery` and `passkey` methods in that
order:

```
5045524e4345424b00000257000000107065726e63652d6261636b75702d7631000000080000
00000000000100000010000102030405060708090a0b0c0d0e0f000000080000019af232b200
00000008000000000001000000000008000000000000000100000008000000000000009c0000
0010505152535455565758595a5b5c5d5e5f00000048606162636465666768696a6b6c6d6e6f
7071727374757677cbcbea0e2ec8e9b68ccc4c679e93ce26cd79022d90c77126a0833d16f56a
271e922710bb0f19a58fc50c97aeaf6919b7000000080000000000000002000000087265636f
76657279000000887ea13ddfcbacd8a13542dece890886486fb8024d0d3cc7f95ed8bb4efad6
6b7398999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaff9d68fc623bdb47dc809fe93
cb00d5d2ffbb9625be50575d2ea96c71ada4c038cadd397e3259d486d7331571b9474c92a019
35874342095872f3f08615025ec4317b864aa7734b274dbba04f479f924e0000000770617373
6b6579000000e0000000187065726e63652d6261636b75702d706173736b65792d7631000000
10c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1000000205a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a
5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a000000883f3e5f6d86926c9c128cf84581574f96840d98
ee5ab53b1ec3b76e2bb25b945ed0d1d2d3d4d5d6d7d8d9dadbdcdddedfe0e1e2e3e4e5e6e751
a96e2b506b6657fb1377f70dd120f5cf738e114c53ff44d33759a8f4dd8832ecb7c2f1ce822b
360fc9ddc1b898230d9ba4d4baa5258c779341428395bf37e31b4e0850828ab66cc698102a73
4189fba1b2d36b4941b2ab03374cdc231b8495ba91dd3b226ab5b3277bde38fa2f6b2ce5377e
a64c73e33b21976c821c128b4c648c1458a542e6da33ddcf1b8166cd26625b74d445bd4b7c83
7b1e7f32c97e593f300f4853151e5b3e8de536eca94c92d4dd40649746fb14fe40bde2fecc9a
0574a535f3d12c164084500f12284da349c99c81d838994854374e4bb99a77c6cc8cf60b514b
68463da131fe2682518bd93341f56363b3b242169c303b
```

### Raw DEFLATE vector

`deflateSync(utf8("pernce".repeat(8)))` — the ASCII string `pernce`
repeated eight times — is:

```
2b482dca4b4e259e0400
```

This depends on fflate's encoder; a change in its output breaks the test
deliberately, so a new backup's compressed bytes never change unnoticed.
