# Exercise 04: key-rotation script (re-wrap data keys with a new KMS key)

**Roadmap task:** Phase 4, "Key-rotation script: re-wrap data keys with a new KMS key".
**You write the code.** This page explains the goal, the file format you work with, and how to test without AWS.

## Background (read first)

Commit "Envelope encryption: a data key per file, wrapped by VAULT_KEY or AWS KMS" (this week) changed how files are
stored. Read `seal()` and `unseal()` in `server/src/lib/crypto.js`. Every stored file now looks like this:

```
"TV2" | wrapper id (1 byte) | wrapped-key length (2 bytes) | wrapped data key | [IV | tag | ciphertext]
```

- The **data key** (32 random bytes) encrypts the file. It is different for every file.
- The **key-encryption key** (KEK) encrypts ("wraps") the data key: wrapper `1` = `VAULT_KEY`, wrapper `2` = AWS KMS.
- Files from before that commit have no header and are encrypted with `VAULT_KEY` directly.

**Rotation** means: move every file's data key to a new KEK, so the old KEK can be retired (a person who knew it left,
or a policy says "rotate yearly"). The point of envelope encryption is that you only re-encrypt the **small wrapped
key** (a few hundred bytes), not the file itself (up to 10 MB).

## The task

Write `server/scripts/rotate-keys.mjs`, run as `npm run rotate-keys --prefix server`, that:

1. Goes through every stored file: `Document.storedName` and `Export.storedName`.
2. For each file: reads the raw bytes from the storage backend, unwraps the data key with whatever wrapper the
   header names, wraps the **same data key** with the new KEK, and writes header + new wrapped key + the **unchanged**
   `[IV | tag | ciphertext]` back under the same name.
3. Old-format files (no header): decrypt with `VAULT_KEY` and `seal()` them again (this one does re-encrypt the file).
4. Prints a summary: how many re-wrapped, how many upgraded from the old format, how many already on the new key,
   how many failed (and which, by document id – never print file contents or keys).
5. Is safe to run twice, and safe to stop halfway: a file is either fully old or fully new, never half-written.

## Files involved

- `server/src/lib/crypto.js` – `seal`, `unseal`, `WRAPPERS`, `kmsWrapper`, `STORES`, `encrypt`, `decrypt`
- `server/src/config.js` – `kmsKeyId`, `fileStore`
- `server/scripts/demo.mjs` – an existing script that connects to MongoDB and uses `lib/crypto.js`; copy its setup
- `server/package.json` – add the `rotate-keys` script
- `DEPLOY.md` – add a short "Rotating the key" section

## Fix approach (in words – no code here on purpose)

- You will need a small new function in `crypto.js`, e.g. `rewrap(blob, toWrapper)`, that returns the new blob.
  It needs the data key in plain form, so it cannot simply call `unseal()` (which returns the file). Look at what
  `unseal()` does step by step and split out the part you need. Keep `unseal()` working exactly as before.
- `kmsWrapper.newKey()` asks KMS for a brand-new data key. For re-wrapping you must wrap an **existing** key instead.
  KMS has a command for that (`EncryptCommand` with `Plaintext`) – add a `wrap(key)` method to both wrappers.
  AWS KMS also has `ReEncrypt`, which never shows you the plaintext key at all. Read about it and decide which you use.
- How does the script know the new KEK? A simple choice: `KMS_KEY_ID` is the new key, and the old key is still
  usable through the id in each file's header. But wrapper id `2` means "KMS" for **both** the old and the new key.
  How will `unwrap` know which KMS key to call? (Hint: for symmetric keys, KMS's `Decrypt` can find the key from the
  `CiphertextBlob` itself if you leave `KeyId` out. Check the AWS docs, then decide.)
- Atomic write per file: with the disk backend, write to `name.tmp` then rename. With GridFS and S3, think about
  what "replace" means. Write down your choice in a `ponytail:` comment if you take a shortcut.

## Hints

- Test with the **local** wrapper first: rotating from `VAULT_KEY` to a fake KMS key is the same code path.
- `blob.subarray()` does not copy; `Buffer.concat()` does. You never need to touch the ciphertext bytes.
- After rotation, `checkIntegrity()` (Admin → Integrity check) must still pass: the plaintext SHA-256 did not change.
- Run the script against a copy of the database first. Never test rotation on the only copy of real files.

## Verify

1. **Unit test** `server/test/rotate.test.js` (copy the fake KMS client from `test/storage.test.js`):
   - a file sealed with the local wrapper, re-wrapped to the fake KMS, opens with `unseal()` and gives the same bytes
   - the `[IV | tag | ciphertext]` part is byte-for-byte identical before and after
   - an old-format file is upgraded and still opens
   - re-wrapping a file that is already on the new key changes nothing (idempotent)
   - a tampered wrapped key is reported as failed and the stored file is left untouched
2. `npm test --prefix server` and `npm run lint` pass.
3. Manual: `npm run demo --prefix server`, run the script, open documents in the website, run the integrity check.
4. If you have an AWS account: rotate to a second KMS key and find the `Encrypt`/`ReEncrypt` events in CloudTrail.
5. Tick the task in `docs/ROADMAP.md` in the same commit.

## Questions to be ready for (viva / interview)

- Why is rotating a KEK cheap with envelope encryption, and what would rotation cost without it?
- KMS has "automatic key rotation" for a key. What does it rotate, and why does it not need a script like yours?
- If the script crashes after 600 of 1,000 files, what state is the system in, and why can you simply run it again?
