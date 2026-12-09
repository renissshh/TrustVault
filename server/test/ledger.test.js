import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-ledger-'));
const { Block, Document } = await import('../src/models.js');
const { storeFile, sha256 } = await import('../src/lib/crypto.js');
const { addBlock, checkIntegrity } = await import('../src/lib/ledger.js');

// ponytail: an in-memory Block collection with the unique index on `index`; the e2e suite covers real MongoDB.
let rows = [];
let docs = [];
const tick = () => new Promise((r) => setImmediate(r)); // a DB round trip, so parallel calls interleave
const sorted = (dir) => [...rows].sort((a, b) => dir * (a.index - b.index));
Object.assign(Block, {
  findOne: () => ({ sort: async () => { await tick(); return sorted(-1)[0] ?? null; } }),
  find: () => ({ sort: async () => sorted(1) }),
  create: async (b) => {
    await tick();
    if (rows.some((r) => r.index === b.index)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
    rows.push({ ...b });
    return b;
  },
});
Document.find = async () => docs;

const fresh = async (n) => {
  rows = [];
  docs = [];
  for (let i = 0; i < n; i++) await addBlock('upload', `doc${i}`, sha256(`file ${i}`));
};

test('an untouched chain passes, starting from the genesis hash', async () => {
  await fresh(4);
  assert.equal(rows[0].prevHash, '0'.repeat(64));
  assert.ok(rows.slice(1).every((b, i) => b.prevHash === rows[i].hash), 'each block points at the one before');
  const r = await checkIntegrity();
  assert.equal(r.ok, true);
  assert.equal(r.blocks, 4);
  assert.deepEqual(r.problems, []);
});

test('an edited block is reported, and only that block', async () => {
  await fresh(4);
  rows[1].action = 'delete';
  const r = await checkIntegrity();
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ['Block #1: contents were edited']);
});

test('an edit with a recomputed hash breaks the link of the next block', async () => {
  await fresh(4);
  const forged = { ...rows[1], fileHash: sha256('forged file') };
  forged.hash = sha256(`${forged.index}|${forged.action}|${forged.docId}|${forged.fileHash}|${forged.prevHash}|${new Date(forged.at).toISOString()}`);
  rows[1] = forged;
  assert.deepEqual((await checkIntegrity()).problems, ['Block #2: link to previous block is broken']);
});

test('a deleted block breaks the chain at the next one', async () => {
  await fresh(4);
  rows.splice(2, 1);
  assert.deepEqual((await checkIntegrity()).problems, ['Block #3: link to previous block is broken']);
});

test('parallel appends get unique indexes and still form one chain', async () => {
  await fresh(0);
  await Promise.all([0, 1, 2].map((i) => addBlock('upload', `p${i}`, sha256(`p${i}`))));
  assert.deepEqual(sorted(1).map((b) => b.index), [0, 1, 2], 'the loser of a race retried with the next index');
  assert.equal((await checkIntegrity()).ok, true);
});

test('a document whose file changed, or that the ledger never saw, is flagged as tampered', async () => {
  await fresh(0);
  const buf = Buffer.from('original file');
  const flags = {};
  const doc = (id, extra) => ({ _id: id, title: id, storedName: extra.storedName, sha256: sha256(buf), tampered: false,
    updateOne: async (u) => { flags[id] = u.tampered; }, ...extra });
  const good = doc('good', { storedName: await storeFile(buf) });
  const swapped = doc('swapped', { storedName: await storeFile(Buffer.from('another file')) });
  const unknown = doc('unknown', { storedName: await storeFile(buf) });
  const missing = doc('missing', { storedName: 'gone.enc' });
  for (const d of [good, swapped, missing]) await addBlock('upload', d._id, d.sha256);
  docs = [good, swapped, unknown, missing];

  const r = await checkIntegrity();
  assert.equal(r.tampered, 3);
  assert.deepEqual(flags, { swapped: true, unknown: true, missing: true }, 'the good document is not touched');

  swapped.tampered = true;
  swapped.storedName = await storeFile(buf); // restored from a backup
  docs = [swapped];
  await checkIntegrity();
  assert.equal(flags.swapped, false, 'the flag is cleared once the file matches again');
});
