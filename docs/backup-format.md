# Encrypted backup file format (`.pernce`)

The format of a Pernce encrypted backup, and fixed test vectors for it.
Reference implementation: `core/src/backupFormat.ts` (bytes, header, AEAD)
and `mobile/src/data/encryptedBackup.ts` (sealing, compression). Issue #34;
background in `docs/whatsapp-research.md` §4 and §7.4.

The server never holds a user's history (sync is a relay that keeps sealed
batches for 30 days), so an encrypted backup is the only copy that survives
losing every device. The file opens with the recovery key alone.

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
  - `passkey`: planned (#37); not written yet.

## Content and compression

The content is `enc("pernce-backup-content-v1", compression, json,
syncMeta)`:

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

The **file version stays 1**: no released build has written a backup yet
(see `CHANGELOG.md`), so compression was added inside version 1 rather than
bumping it. A reader that meets an unknown `compression` value rejects the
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
  json: utf8('{"v":2}'), syncMeta: utf8('{"cursor":7}') })`.

Expected file (hex):

```
5045524e4345424b00000168000000107065726e63652d6261636b75702d7631000000080000
00000000000100000010000102030405060708090a0b0c0d0e0f000000080000019af232b200
00000008000000000001000000000008000000000000000100000008000000000000003f0000
0010505152535455565758595a5b5c5d5e5f00000048606162636465666768696a6b6c6d6e6f
7071727374757677cbcbea0e2ec8e9b68ccc4c679e93ce26cd79022d90c77126a0833d16f56a
271e922710bb0f19a58fc50c97aeaf6919b7000000080000000000000001000000087265636f
76657279000000887ea13ddfcbacd8a13542dece890886486fb8024d0d3cc7f95ed8bb4efad6
6b7398999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaff9d68fc623bdb47dc809fe93
cb00d5d2ffbb9625be50575d2ea96c71ada4c038cadd397e3259d486d7331571b9474c92a019
35874342095872f3f08615025ec4317b864aa7734b274dbba04f479f924ea1b2d36b4941b2ab
03374cdc231b8495ba91dd3b226ab5b3277bde38fa2f6b2ce5377ea64c73e33b21976c821c12
8b4c648c18238721f6a840b2a449de23ded6d827bcd1c9d045afa8689474a66f9a
```

(The test holds the canonical value as one unbroken string; the wrapping
here is only for the page.)

### Raw DEFLATE vector

`deflateSync(utf8("pernce".repeat(8)))` — the ASCII string `pernce`
repeated eight times — is:

```
2b482dca4b4e259e0400
```

This depends on fflate's encoder; a change in its output breaks the test
deliberately, so a new backup's compressed bytes never change unnoticed.
