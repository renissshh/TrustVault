import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-storage-'));
const { STORES, storeFile, readFile, removeFile } = await import('../src/lib/crypto.js');

test('every storage backend has the same three methods', () => {
  for (const [name, store] of Object.entries(STORES)) {
    assert.deepEqual(Object.keys(store).sort(), ['get', 'put', 'remove'], name);
  }
});

test('disk backend: only ciphertext reaches the disk, files round-trip, and removing twice is fine', async () => {
  const secret = Buffer.from('PAN ABCPE1234F belongs to Rahul');
  const name = await storeFile(secret);
  assert.match(name, /^[a-f\d]{32}\.enc$/, 'a random name that says nothing about the document');
  const onDisk = fs.readFileSync(path.join(process.env.DATA_DIR, 'storage', name));
  assert.equal(onDisk.includes('ABCPE1234F'), false, 'the stored bytes are encrypted');
  assert.equal(onDisk.subarray(0, 4).toString('latin1'), 'TV2\x01', 'envelope header, data key wrapped by VAULT_KEY');
  assert.deepEqual(await readFile(name), secret);

  await removeFile(name);
  await removeFile(name);
  await assert.rejects(readFile(name), { code: 'ENOENT' });
});

test('S3 backend: SSE-KMS on every upload, and files round-trip (fake S3 client, no AWS account needed)', async () => {
  const { s3Store, encrypt, decrypt } = await import('../src/lib/crypto.js');
  const sdk = await import('@aws-sdk/client-s3');
  // ponytail: an in-memory bucket stands in for S3; a real-bucket check is a manual step in DEPLOY.md.
  const objects = new Map();
  const sent = [];
  const client = {
    send: async (cmd) => {
      sent.push(cmd);
      const { Key, Body } = cmd.input;
      if (cmd instanceof sdk.PutObjectCommand) objects.set(Key, Buffer.from(Body));
      if (cmd instanceof sdk.DeleteObjectCommand) objects.delete(Key);
      if (cmd instanceof sdk.GetObjectCommand) {
        if (!objects.has(Key)) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
        return { Body: { transformToByteArray: async () => new Uint8Array(objects.get(Key)) } };
      }
      return {};
    },
  };
  const s3 = s3Store(client, sdk, { bucket: 'tv-files', kmsKeyId: 'alias/trustvault' });
  const secret = Buffer.from('Aadhaar 2341 2341 2346');

  await s3.put('a.enc', encrypt(secret));
  assert.deepEqual(sent[0].input, {
    Bucket: 'tv-files', Key: 'a.enc', Body: sent[0].input.Body, ServerSideEncryption: 'aws:kms', SSEKMSKeyId: 'alias/trustvault',
  });
  assert.equal(objects.get('a.enc').includes('2341'), false, 'S3 only ever receives ciphertext');
  assert.deepEqual(decrypt(await s3.get('a.enc')), secret);

  await s3.remove('a.enc');
  assert.equal(sent.at(-1).input.Bucket, 'tv-files');
  await assert.rejects(s3.get('a.enc'), { name: 'NoSuchKey' });
});

test('envelope encryption: a new data key per file, old VAULT_KEY files still open, tampering is caught', async () => {
  const { seal, unseal, encrypt, decrypt } = await import('../src/lib/crypto.js');
  const buf = Buffer.from('12th marksheet scan');
  const [a, b] = await Promise.all([seal(buf), seal(buf)]);
  const wrappedKey = (blob) => blob.subarray(6, 6 + blob.readUInt16BE(4));
  assert.notDeepEqual(wrappedKey(a), wrappedKey(b), 'each file has its own data key');
  assert.throws(() => decrypt(a.subarray(6 + a.readUInt16BE(4))), 'VAULT_KEY alone cannot open the file');
  assert.deepEqual(await unseal(a), buf);

  assert.deepEqual(await unseal(encrypt(buf)), buf, 'a file stored before envelope encryption still opens');

  const badKey = Buffer.from(a);
  badKey[10] ^= 1; // flip one bit of the wrapped data key
  await assert.rejects(unseal(badKey));
  const badFile = Buffer.from(a);
  badFile[badFile.length - 1] ^= 1; // flip one bit of the ciphertext
  await assert.rejects(unseal(badFile));
});

test('envelope encryption with AWS KMS (fake KMS client): GenerateDataKey to seal, Decrypt to open', async () => {
  const crypto = await import('node:crypto');
  const { seal, unseal, kmsWrapper, WRAPPERS, encrypt, decrypt } = await import('../src/lib/crypto.js');
  const sdk = await import('@aws-sdk/client-kms');
  // ponytail: the fake KMS wraps with its own key in memory; a real-key check is a manual step in DEPLOY.md.
  const master = crypto.randomBytes(32);
  const calls = [];
  const client = {
    send: async (cmd) => {
      calls.push(cmd.constructor.name);
      assert.equal(cmd.input.KeyId, 'alias/trustvault');
      if (cmd instanceof sdk.GenerateDataKeyCommand) {
        assert.equal(cmd.input.KeySpec, 'AES_256');
        const key = crypto.randomBytes(32);
        return { Plaintext: new Uint8Array(key), CiphertextBlob: new Uint8Array(encrypt(key, master)) };
      }
      return { Plaintext: new Uint8Array(decrypt(Buffer.from(cmd.input.CiphertextBlob), master)) };
    },
  };
  const kms = kmsWrapper(client, sdk, 'alias/trustvault');
  const buf = Buffer.from('PAN card front and back');
  const blob = await seal(buf, kms);
  assert.equal(blob[3], 2, 'the file records that KMS wrapped its key');

  await assert.rejects(unseal(blob), /not configured/, 'without KMS configured the server says why it cannot open the file');
  WRAPPERS[2] = kms;
  try {
    assert.deepEqual(await unseal(blob), buf);
    assert.deepEqual(calls, ['GenerateDataKeyCommand', 'DecryptCommand']);
  } finally {
    delete WRAPPERS[2];
  }
});
