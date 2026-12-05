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
const { Document, Block, Audit } = await import('../src/models.js');
const { default: documentRoutes, expiryDay } = await import('../src/routes/documents.js');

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
