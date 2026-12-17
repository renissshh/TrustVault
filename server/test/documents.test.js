import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-documents-'));
const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { Document, Block, Audit, Share } = await import('../src/models.js');
const { default: documentRoutes, expiryDay } = await import('../src/routes/documents.js');
const { storeFile, sha256 } = await import('../src/lib/crypto.js');

test('expiryDay: empty is no date, a real day is UTC midnight, anything else is a 400', () => {
  assert.equal(expiryDay(''), undefined);
  assert.equal(expiryDay(undefined), undefined);
  assert.equal(expiryDay('2030-12-31').toISOString(), '2030-12-31T00:00:00.000Z');
  assert.equal(expiryDay('2028-02-29').toISOString(), '2028-02-29T00:00:00.000Z', 'leap day');
  for (const bad of ['soon', '2026-02-31', '2027-02-29', '2030-13-01', '31-12-2030', '2030-12-31T10:00', ['2030-12-31']]) {
    assert.throws(() => expiryDay(bad), { status: 400 }, JSON.stringify(bad));
  }
});

test('an upload with a bad expiry date is a 400 and stores no file', async () => {
  // ponytail: stubbed models stand in for MongoDB; create still runs Mongoose's own validation.
  const created = [];
  const real = { exists: Document.exists, create: Document.create, findOne: Block.findOne, blockCreate: Block.create, audit: Audit.create };
  Document.exists = async () => null;
  Document.create = async (o) => {
    await new Document(o).validate();
    const doc = { ...o, id: 'd1', _id: 'd1', updateOne: async () => {} };
    created.push(doc);
    return doc;
  };
  Block.findOne = () => ({ sort: async () => null });
  Block.create = async (b) => b;
  Audit.create = async () => {};

  const app = express();
  app.use((req, res, next) => { req.user = { _id: '64b000000000000000000001' }; next(); });
  app.use(documentRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer();
  const storage = path.join(process.env.DATA_DIR, 'storage');
  const stored = () => (fs.existsSync(storage) ? fs.readdirSync(storage).length : 0);
  const upload = (expiry) => {
    const form = new FormData();
    form.append('type', 'class10'); // not OCR-checked, so the test stays offline
    form.append('file', new Blob([png], { type: 'image/png' }), 'marks.png');
    for (const e of [].concat(expiry)) form.append('expiryDate', e);
    return fetch(`http://localhost:${server.address().port}/`, { method: 'POST', body: form }).then((r) => r.status);
  };

  try {
    assert.equal(await upload('2026-02-31'), 400, 'a day that does not exist');
    assert.equal(await upload(['2030-12-31', '2031-01-01']), 400, 'the field sent twice (an array)');
    assert.equal(stored(), 0, 'nothing was written to storage');
    assert.equal(created.length, 0);

    assert.equal(await upload('2030-12-31'), 201);
    assert.equal(created[0].expiryDate.toISOString(), '2030-12-31T00:00:00.000Z');
    assert.equal(stored(), 1);
  } finally {
    server.close();
    Object.assign(Document, { exists: real.exists, create: real.create });
    Object.assign(Block, { findOne: real.findOne, create: real.blockCreate });
    Audit.create = real.audit;
  }
});

test('the type cannot change while a check is running, and only one of two parallel re-types starts a check', async () => {
  // ponytail: a stubbed model stands in for MongoDB; updateOne mimics the conditional claim on autoCheck.state.
  const file = Buffer.from('marksheet bytes');
  const state = { autoCheck: 'running' };
  const saved = [];
  const fakeDoc = () => ({
    _id: 'd1', id: 'd1', owner: 'u1', type: 'class10', title: '10th Marksheet', status: 'stored', mime: 'image/png',
    storedName: stored, sha256: sha256(file), autoCheck: { state: state.autoCheck, checks: [] },
    save: async function () { saved.push(this.type); }, updateOne: async () => {},
  });
  const stored = await storeFile(file);
  const real = { findOne: Document.findOne, updateOne: Document.updateOne, exists: Document.exists, audit: Audit.create };
  Document.findOne = async () => fakeDoc();
  Document.updateOne = async (filter, update) => {
    if (filter['autoCheck.state']?.$ne === state.autoCheck) return { modifiedCount: 0 };
    state.autoCheck = update['autoCheck.state'];
    return { modifiedCount: 1 };
  };
  Document.exists = async () => null;
  Audit.create = async () => {};

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'u1' }; next(); });
  app.use(documentRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const retype = () => fetch(`http://localhost:${server.address().port}/d1/type`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'class12' }), // unchecked type: stays offline
  }).then((r) => r.status);

  try {
    assert.equal(await retype(), 409, 'refused while the upload check is still running');
    assert.deepEqual(saved, []);

    state.autoCheck = 'done';
    const statuses = (await Promise.all([retype(), retype()])).sort();
    assert.deepEqual(statuses, [200, 409], 'two re-types at once: one wins');
    assert.deepEqual(saved, ['class12'], 'only the winner changed the document');
  } finally {
    server.close();
    Object.assign(Document, { findOne: real.findOne, updateOne: real.updateOne, exists: real.exists });
    Audit.create = real.audit;
  }
});

test('a check that finishes after its document was deleted adds no ledger block', async () => {
  const { checkInBackground } = await import('../src/routes/documents.js');
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('College certificate of completion awarded to a student', { font: await pdf.embedFont(StandardFonts.Helvetica) });
  const buf = Buffer.from(await pdf.save());

  // ponytail: plain objects stand in for Mongoose documents. updateOne answers like Mongoose: matchedCount 0 when the
  // document no longer exists.
  const blocks = [];
  const real = { find: Document.find, findOne: Block.findOne, create: Block.create };
  Document.find = async () => []; // the owner's other documents
  Block.findOne = () => ({ sort: async () => null });
  Block.create = async (b) => { blocks.push(b.action); return b; };
  const doc = (matchedCount) => ({ _id: 'd1', owner: 'u1', type: 'certificate', sha256: sha256(buf), updateOne: async () => ({ matchedCount }) });
  const check = (d) => checkInBackground(d, [{ buf, mime: 'application/pdf' }], '', null);
  try {
    await check(doc(1));
    assert.equal(blocks.length, 1, 'a document that still exists gets its verified/rejected block');
    assert.ok(['verified', 'rejected'].includes(blocks[0]));

    await check(doc(0));
    assert.equal(blocks.length, 1, 'a deleted document gets none');
  } finally {
    Object.assign(Document, { find: real.find });
    Object.assign(Block, { findOne: real.findOne, create: real.create });
  }
});

test('two deletes of one document at once: one wins, one ledger block, and the file is removed', async () => {
  // ponytail: a stubbed model stands in for MongoDB; findOneAndDelete matches only while the record exists.
  const file = Buffer.from('pan card bytes');
  const storedName = await storeFile(file);
  let exists = true;
  const blocks = [];
  const audits = [];
  const real = { del: Document.findOneAndDelete, shares: Share.deleteMany, findOne: Block.findOne, create: Block.create, audit: Audit.create };
  Document.findOneAndDelete = async () => {
    if (!exists) return null;
    exists = false;
    return { _id: 'd1', title: 'PAN Card', storedName, sha256: sha256(file) };
  };
  Share.deleteMany = async () => {};
  Block.findOne = () => ({ sort: async () => null });
  Block.create = async (b) => { blocks.push(b.action); return b; };
  Audit.create = async (a) => { audits.push(a.action); };

  const app = express();
  app.use((req, res, next) => { req.user = { _id: 'u1' }; next(); });
  app.use(documentRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const del = () => fetch(`http://localhost:${server.address().port}/d1`, { method: 'DELETE' }).then((r) => r.status);
  try {
    assert.deepEqual((await Promise.all([del(), del()])).sort(), [200, 404]);
    assert.deepEqual(blocks, ['delete'], 'one "delete" block');
    assert.deepEqual(audits, ['document.delete'], 'one audit entry');
    assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'storage', storedName)), false, 'the encrypted file is gone');
  } finally {
    server.close();
    Object.assign(Document, { findOneAndDelete: real.del });
    Share.deleteMany = real.shares;
    Object.assign(Block, { findOne: real.findOne, create: real.create });
    Audit.create = real.audit;
  }
});
