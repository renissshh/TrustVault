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
