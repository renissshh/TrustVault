import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-verify-'));
const { PDFDocument, StandardFonts } = await import('pdf-lib');
const { runChecks } = await import('../src/lib/verify.js');

// A one-page PDF; `edit` can change it before saving. Saved without object streams so its dictionaries stay
// plain text, and with `updateMetadata: false` so pdf-lib keeps the Producer we set (it writes it as hex UTF-16).
async function makePdf(edit = () => {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Certificate of completion awarded to a student', { font: await pdf.embedFont(StandardFonts.Helvetica) });
  pdf.setProducer('Scanner Pro 2');
  edit(pdf);
  return Buffer.from(await pdf.save({ useObjectStreams: false, updateMetadata: false }));
}
// What an editor's "save" adds: an incremental update after the first %%EOF.
const appendRevision = (buf) => Buffer.concat([buf, Buffer.from('\n1 0 obj\n<< >>\nendobj\nstartxref\n0\n%%EOF\n')]);

async function originality(buf) {
  const { checks } = await runChecks({ type: 'other', sources: [{ buf, mime: 'application/pdf' }] });
  return Object.fromEntries(checks.map((c) => [c.name, c]));
}

test('a plain PDF passes both originality checks', async () => {
  const c = await originality(await makePdf());
  assert.equal(c['No editing software in PDF metadata'].ok, true);
  assert.match(c['No editing software in PDF metadata'].detail, /Scanner Pro 2/); // hex UTF-16 is read as text
  assert.equal(c['PDF not modified after it was created'].ok, true);
  assert.equal(c['PDF not modified after it was created'].detail, '1 revision(s)');
});

test('an editor named in the Producer fails the metadata check, as hex UTF-16 or as a literal string', async () => {
  const hex = await originality(await makePdf((pdf) => pdf.setProducer('iLovePDF')));
  assert.equal(hex['No editing software in PDF metadata'].ok, false);
  assert.equal(hex['No editing software in PDF metadata'].detail, 'made with iLovePDF');

  const literal = Buffer.from((await makePdf()).toString('latin1')
    .replace(/\/Producer <[0-9A-F]+>/, '/Producer (Adobe Photoshop 25.0)'), 'latin1');
  assert.equal((await originality(literal))['No editing software in PDF metadata'].detail, 'made with Photoshop');
});

test('a PDF saved again after it was created fails the revision check', async () => {
  const c = await originality(appendRevision(await makePdf()));
  assert.equal(c['PDF not modified after it was created'].ok, false);
  assert.equal(c['PDF not modified after it was created'].detail, '2 revision(s)');
});

test('a digitally signed PDF may have extra revisions (the signature is one)', async () => {
  const signed = await makePdf((pdf) => pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 0, 0, 0] })));
  const c = await originality(appendRevision(signed));
  assert.equal(c['Digitally signed PDF (e.g. e-PAN / e-Aadhaar / DigiLocker)'].ok, true);
  assert.equal(c['PDF not modified after it was created'].ok, true);
});
