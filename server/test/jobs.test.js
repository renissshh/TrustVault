import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-jobs-'));
const { PDFDocument, StandardFonts } = await import('pdf-lib');
const { storeFile, sha256 } = await import('../src/lib/crypto.js');
const { Document, Export } = await import('../src/models.js');
const { recheckStale, removeExports, run } = await import('../src/jobs.js');

test('checks cut off by a restart are re-run, and a missing file ends as failed', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('College certificate of completion awarded to a student', { font: await pdf.embedFont(StandardFonts.Helvetica) });
  const buf = Buffer.from(await pdf.save());

  const saved = {};
  // ponytail: plain objects stand in for Mongoose documents; the e2e suite covers real MongoDB.
  const fakeDoc = (id, extra) => ({ _id: id, owner: 'u1', type: 'other', mime: 'application/pdf', autoCheck: { state: 'running' },
    updateOne: async (u) => { saved[id] = { ...saved[id], ...u }; }, ...extra });
  const stale = [
    fakeDoc('ok', { storedName: await storeFile(buf), sha256: sha256(buf) }),
    fakeDoc('gone', { storedName: 'missing.enc', sha256: sha256(buf) }),
  ];
  let staleQuery;
  const real = { find: Document.find, exists: Document.exists };
  Object.assign(Document, {
    find: async (q) => (q['autoCheck.state'] ? ((staleQuery = q), stale) : []), // second call: the owner's other documents
    exists: async () => null,
  });
  try {
    const before = new Date();
    assert.equal(await recheckStale(before), 2);
    assert.deepEqual(staleQuery, { 'autoCheck.state': 'running', updatedAt: { $lt: before } }, 'only checks started before this process');

    assert.equal(saved.ok.autoCheck.state, 'done');
    assert.ok(saved.ok.autoCheck.checks.some((c) => c.name.startsWith('File is unique') && c.ok));
    assert.ok(saved.ok.wordsEnc, 'words saved for the cross-document check');

    assert.equal(saved.gone.tampered, true, 'a missing file is flagged by openDocument');
    assert.equal(saved.gone.autoCheck.state, 'failed', 'and is not retried on every run');
  } finally {
    Object.assign(Document, real);
  }
});

test("an account's export ZIPs are deleted with it: the file and the record", async () => {
  const name = await storeFile(Buffer.from('zip bytes'));
  const file = path.join(process.env.DATA_DIR, 'storage', name);
  const deleted = [];
  let query;
  const realFind = Export.find;
  Export.find = async (q) => { query = q; return [{ storedName: name, deleteOne: async () => deleted.push(name) }]; };
  try {
    assert.ok(fs.existsSync(file), 'the ZIP is on disk first');
    await removeExports({ user: 'u1' });
    assert.deepEqual(query, { user: 'u1' });
    assert.equal(fs.existsSync(file), false, 'file removed');
    assert.deepEqual(deleted, [name], 'record removed');
  } finally {
    Export.find = realFind;
  }
});

test('one reminder that cannot be sent does not stop the other reminders, the export cleanup or the anchor', async () => {
  const reminded = [];
  const doc = (id, owner) => ({ _id: id, title: 'PAN Card', owner, expiryDate: new Date('2030-01-01'), updateOne: async (u) => reminded.push([id, u]) });
  let exportQuery;
  const real = { find: Document.find, exportFind: Export.find };
  // owner null: the account behind the document is gone, so building the email throws
  Document.find = () => ({ populate: async () => [doc('broken', null), doc('fine', { name: 'Asha', email: 'asha@trustvault.demo' })] });
  Export.find = async (q) => { exportQuery = q; return []; };
  try {
    await run();
    assert.deepEqual(reminded, [['fine', { reminded: true }]], 'the next reminder is sent; the broken one stays unreminded for the next run');
    assert.ok(exportQuery?.expiresAt?.$lt instanceof Date, 'expired export ZIPs are still cleaned up');

    exportQuery = undefined;
    Document.find = () => ({ populate: async () => { throw new Error('database hiccup'); } });
    await run();
    assert.ok(exportQuery, 'a failing step does not stop the steps after it');
  } finally {
    Object.assign(Document, { find: real.find });
    Export.find = real.exportFind;
  }
});
