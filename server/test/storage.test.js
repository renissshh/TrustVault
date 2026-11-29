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
  assert.equal(onDisk.length, secret.length + 28, '12-byte IV + 16-byte tag + ciphertext');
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
