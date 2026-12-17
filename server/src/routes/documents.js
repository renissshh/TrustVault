import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import config from '../config.js';
import { Document, Export, Share } from '../models.js';
import { sha256, storeFile, removeFile, openDocument, encryptText, decryptText, randomToken } from '../lib/crypto.js';
import { runChecks, normalizeNumber, numberIsValid, maskNumber, STRICT_TYPES, NUMBER_HINTS } from '../lib/verify.js';
import { sniffType, watermark, compress, compressTo, zip, mergeSides } from '../lib/files.js';
import { assertDocAccess, useGrant } from '../lib/access.js';
import { addBlock } from '../lib/ledger.js';
import { sendMail, sendMailInBackground } from '../lib/mail.js';
import { httpError, audit, esc, maskEmail, objectId, text } from '../lib/util.js';
import { requireVault } from '../middleware/auth.js';
import { log } from '../lib/log.js';
import { queue } from '../lib/queue.js';

export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
export const TYPE_LABELS = {
  pan: 'PAN Card', aadhaar: 'Aadhaar Card', license: 'Driving Licence', class10: '10th Marksheet', class12: '12th Marksheet',
  marksheet: 'Semester Marksheet', certificate: 'College Certificate', other: 'Other document',
};
// A document type sent in a request: one of the keys above, as a string. TYPE_LABELS[t] alone is not enough:
// inherited names like "constructor" are truthy too, and an array ['pan'] is read as "pan".
export const isDocType = (t) => typeof t === 'string' && Object.hasOwn(TYPE_LABELS, t);
// Kept safely but not checked or sent for verification: 10th and 12th marksheets, and "Other".
export const UNCHECKED = ['class10', 'class12'];

function readNumber(type, raw) {
  const number = normalizeNumber(raw);
  if (STRICT_TYPES.includes(type) && !numberIsValid(type, number)) throw httpError(400, NUMBER_HINTS[type]);
  return number;
}

// The optional expiry date from the upload form (<input type="date">): "" or a real YYYY-MM-DD day, else a 400.
// Checked before the file is stored: Mongoose rejecting it later meant a 500 and an encrypted file with no record.
// Round-tripping catches days that do not exist ("2026-02-31" would roll over to 3 March).
export function expiryDay(value) {
  if (value == null || value === '') return undefined;
  const day = text(value); // an array (the field sent twice) becomes '' and fails the format check below
  const date = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw httpError(400, 'Enter the expiry date as a day (like 2030-12-31), or leave it empty.');
  }
  return date;
}

const initialStatus = (type) => (type === 'other' || UNCHECKED.includes(type) ? 'stored' : 'pending');

// OCR can take a few seconds, so it runs after we've replied. The page polls for the result.
// There is no human verifier: a checked document is VERIFIED only when every automatic check passes, otherwise it is
// NOT VERIFIED with the failed checks listed, so the student can upload a better copy.
// Never rejects; the returned promise lets jobs.js re-run stale checks one at a time.
export function checkInBackground(doc, sources, number, duplicate) {
  if (UNCHECKED.includes(doc.type)) return doc.updateOne({ autoCheck: { state: 'skipped', checks: [] } }).catch(() => {});
  return otherWords(doc)
    .then((others) => runChecks({ type: doc.type, number, sources, duplicate, others }))
    .then(async ({ words, ...autoCheck }) => {
      const failed = autoCheck.checks.filter((c) => !c.ok).map((c) => c.name);
      const decided = doc.type === 'other' ? {} : failed.length
        ? { status: 'rejected', reviewNote: `Not verified: ${failed.join('; ')}.`, reviewedAt: new Date() }
        : { status: 'verified', reviewNote: '', reviewedAt: new Date() };
      const saved = await doc.updateOne({ autoCheck, wordsEnc: encryptText(JSON.stringify(words)), ...decided });
      // Deleted while the check ran (OCR takes seconds): no "verified"/"rejected" block after its "delete" block.
      if (decided.status && saved?.matchedCount) await addBlock(decided.status, doc._id, doc.sha256);
    })
    .catch((e) => {
      log.error({ err: e, docId: String(doc._id) }, 'Auto-check failed');
      return doc.updateOne({ autoCheck: { state: 'failed', score: 0, checks: [] } }).catch(() => {});
    });
}
// In-process by default; with QUEUE=sqs the worker checks the stored file (front + back as the merged file, like a
// re-type). If the queue cannot be reached, check here instead, so no document waits forever.
function startChecks(doc, ...args) {
  if (!queue) return checkInBackground(doc, ...args);
  return queue.send({ docId: String(doc._id) }).catch((err) => {
    log.error({ err, docId: String(doc._id) }, 'Could not queue the check; running it in the API');
    return checkInBackground(doc, ...args);
  });
}

// Words read from the owner's other checked documents, for the "matches your other documents" check.
async function otherWords(doc) {
  const others = await Document.find({ owner: doc.owner, _id: { $ne: doc._id }, wordsEnc: { $exists: true } });
  return others.map((o) => { try { return { label: TYPE_LABELS[o.type], words: JSON.parse(decryptText(o.wordsEnc)) }; } catch { return null; } }).filter(Boolean);
}
const MAX_ATTACHMENT = 18 * 1024 * 1024; // Gmail's limit is 25 MB including encoding overhead
const kb = (n) => Math.ceil(n / 1024);
// Readable one-time ZIP password, e.g. "K7QM-2XWD-9HPR" (no 0/O/1/I to avoid typos).
const zipPassword = () => Array.from({ length: 3 }, () =>
  Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('')).join('-');

export const docView = (d) => ({
  id: d.id, type: d.type, title: d.title, numberMasked: d.numberMasked, originalName: d.originalName, mime: d.mime, sides: d.sides,
  size: d.size, sha256: d.sha256, status: d.status, autoCheck: d.autoCheck, reviewNote: d.reviewNote, reviewedAt: d.reviewedAt,
  expiryDate: d.expiryDate, tampered: d.tampered, createdAt: d.createdAt,
});

const r = Router();

r.get('/', async (req, res) => {
  const docs = await Document.find({ owner: req.user._id }).sort({ createdAt: -1 });
  res.json(docs.map(docView));
});

// "file" = front (or the only page); optional "back" = back side of a card.
r.post('/', upload.fields([{ name: 'file', maxCount: 1 }, { name: 'back', maxCount: 1 }]), async (req, res) => {
  const front = req.files?.file?.[0];
  const back = req.files?.back?.[0];
  const sources = [front, back].filter(Boolean).map((f) => ({ buf: f.buffer, mime: sniffType(f.buffer), name: f.originalname }));
  if (!front || sources.some((s) => !s.mime)) throw httpError(400, 'Upload a PDF, JPG, PNG or WEBP file (max 10 MB).');
  const { type, title, expiryDate } = req.body;
  if (!isDocType(type)) throw httpError(400, 'Choose a document type.');
  const number = readNumber(type, req.body.number);
  const expires = expiryDay(expiryDate);

  const { buf, mime } = back ? await mergeSides(sources[0].buf, sources[0].mime, sources[1].buf, sources[1].mime) : sources[0];
  const hash = sha256(buf);
  if (await Document.exists({ owner: req.user._id, sha256: hash })) throw httpError(409, 'You already uploaded this exact file.');
  const duplicate = await Document.exists({ sha256: { $in: [hash, ...sources.map((s) => sha256(s.buf))] } });

  const doc = await Document.create({
    owner: req.user._id, type, title: text(title).trim() || TYPE_LABELS[type],
    numberEnc: number ? encryptText(number) : undefined, numberMasked: maskNumber(type, number),
    originalName: sources.map((s) => s.name).join(' + '), sides: sources.length, mime, size: buf.length,
    storedName: await storeFile(buf), sha256: hash, expiryDate: expires, status: initialStatus(type),
  });
  await addBlock('upload', doc._id, hash);
  await audit(req, 'document.upload', `${doc.title} (${TYPE_LABELS[type]}${back ? ', front + back' : ''})`);
  res.status(201).json(docView(doc));
  startChecks(doc, sources, number, duplicate);
});

// Re-file a document under the right type (e.g. an "Other" upload that is really a PAN card).
r.patch('/:id/type', async (req, res) => {
  const doc = await Document.findOne({ _id: req.params.id, owner: req.user._id });
  if (!doc) throw httpError(404, 'Document not found.');
  if (doc.status === 'verified') throw httpError(400, 'Verified documents cannot change type. Upload a new copy instead.');
  const { type } = req.body ?? {};
  if (!isDocType(type)) throw httpError(400, 'Choose a document type.');
  const number = readNumber(type, req.body.number);
  const buf = await openDocument(doc);
  // Not while a check is running: the older check, written for the old type, could finish last and overwrite the new
  // result (or add a "rejected" block for a type the document no longer has). The claim is atomic, so two re-types
  // sent at once cannot both start checks. ponytail: with QUEUE=sqs a message lost to the dead-letter queue leaves the
  // document "running" until the API restarts (recheckStale); a "stuck since" age limit here is the upgrade.
  const claimed = await Document.updateOne({ _id: doc._id, 'autoCheck.state': { $ne: 'running' } }, { 'autoCheck.state': 'running' });
  if (!claimed.modifiedCount) throw httpError(409, 'This document is still being checked. Change its type when the check has finished.');
  const from = TYPE_LABELS[doc.type];

  if (doc.title === from) doc.title = TYPE_LABELS[type];
  Object.assign(doc, {
    type, numberEnc: number ? encryptText(number) : undefined, numberMasked: maskNumber(type, number),
    status: initialStatus(type), reviewNote: undefined, autoCheck: { state: 'running', checks: [] },
  });
  await doc.save();
  await audit(req, 'document.retype', `${doc.title}: ${from} -> ${TYPE_LABELS[type]}`);
  res.json(docView(doc));
  const duplicate = await Document.exists({ sha256: doc.sha256, _id: { $ne: doc._id } });
  startChecks(doc, [{ buf, mime: doc.mime }], number, duplicate);
});

// Owner, or staff with the student's consent (logged + the student is emailed). Needs the viewer's vault unlocked.
r.post('/:id/view', async (req, res) => {
  const doc = await Document.findById(req.params.id).populate('owner', 'name email');
  if (!doc) throw httpError(404, 'Document not found.');
  const own = doc.owner._id.equals(req.user._id);
  const grant = own ? null : await assertDocAccess(req.user, doc);
  await requireVault(req);

  const buf = await openDocument(doc);
  const label = `${req.user.email} | ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC | TrustVault`;
  const out = await watermark(buf, doc.mime, label);
  if (grant) await useGrant(grant, doc); // atomic one-time claim: a parallel second open gets 403 here, before anything is sent
  await audit(req, own ? 'document.view' : 'record.view', doc.title, doc.owner._id);
  if (!own) {
    sendMailInBackground({
      to: doc.owner.email, subject: 'Your document was viewed', title: 'Your record was accessed',
      body: `<p>${esc(req.user.name)} (${req.user.role}) viewed your document <b>${esc(doc.title)}</b> at ${new Date().toUTCString()}.</p>
        <p>You can see every access on your Activity page.</p>`,
    });
  }
  res.set({ 'Content-Type': doc.mime, 'Cache-Control': 'no-store', 'Content-Disposition': 'inline' }).send(out);
});

// The record is claimed and deleted in one query, so of two deletes sent at once only one writes the "delete" block
// and audit entry; the other gets a 404. The file goes last: a storage error then leaves an encrypted file with no
// record (logged), never a record whose file is gone, which the integrity check would report as tampering.
// ponytail: a logged orphan is removed by hand; a sweep that deletes stored files no record points to is the upgrade.
r.delete('/:id', async (req, res) => {
  const doc = await Document.findOneAndDelete({ _id: req.params.id, owner: req.user._id });
  if (!doc) throw httpError(404, 'Document not found.');
  await Share.deleteMany({ doc: doc._id });
  await addBlock('delete', doc._id, doc.sha256);
  await audit(req, 'document.delete', doc.title);
  await removeFile(doc.storedName).catch((err) => log.error({ err, storedName: doc.storedName }, 'Could not delete a document file'));
  res.json({ ok: true });
});

// Compress -> ZIP -> email. Nothing is downloaded in the browser.
r.post('/export', async (req, res) => {
  const { ids = [], quality = 'medium' } = req.body ?? {};
  if (!Array.isArray(ids) || ids.length > 100) throw httpError(400, 'Choose up to 100 documents.');
  ids.forEach(objectId);
  // targetKB: each file must be at most this size (e.g. 200 for "max 200 KB" on an application form)
  const targetKB = req.body?.targetKB ? Math.round(Number(req.body.targetKB)) : null;
  if (targetKB != null && !(targetKB >= 20 && targetKB <= 10240)) throw httpError(400, 'Choose a size limit between 20 KB and 10240 KB.');
  if (!targetKB && !['original', 'medium', 'small'].includes(quality)) throw httpError(400, 'Choose a size: original, medium or small.');
  await requireVault(req);
  const docs = await Document.find({ owner: req.user._id, ...(ids.length && { _id: { $in: ids } }) });
  if (!docs.length) throw httpError(400, 'No documents selected.');

  let before = 0;
  const entries = [];
  const tooBig = [];
  for (const [i, doc] of docs.entries()) {
    const buf = await openDocument(doc);
    before += buf.length;
    const { buf: out, ext, fits = true } = targetKB ? await compressTo(buf, doc.mime, targetKB * 1024) : await compress(buf, doc.mime, quality);
    const base = doc.title.replace(/[^\w\- ]+/g, '').trim() || 'document';
    if (!fits) tooBig.push(`${doc.title} (${kb(out.length)} KB)`);
    entries.push({ name: `${i + 1}-${base}.${ext}`, buf: out, kb: kb(out.length) });
  }
  // The password is shown on screen only - never emailed - so a hacked inbox alone can't open the ZIP.
  const password = zipPassword();
  const archive = await zip(entries, password);
  const sizes = entries.map((e) => `${e.name} - ${e.kb} KB`);
  const summary = `${docs.length} file(s): ${kb(before)} KB reduced to ${kb(archive.length)} KB (${targetKB ? `each file max ${targetKB} KB` : `${quality} quality`})`;
  const note = tooBig.length ? ` Could not get under ${targetKB} KB: ${tooBig.join(', ')} - PDFs can only be shrunk a little; upload a photo instead.` : '';
  const howToOpen = `<p>The ZIP is <b>password-protected (AES-256)</b>. The password was shown on screen when you requested it - it is not in this email.</p>
    <p><b>Windows' own "Extract All" cannot open it.</b> Use the free <a href="https://www.7-zip.org/">7-Zip</a>, WinRAR, or your phone's file manager:</p>
    <ol><li>Save the ZIP.</li><li>Right-click it and choose <b>7-Zip &rarr; Extract Here</b> (on Windows 11, click <b>Show more options</b> first).</li><li>Type the password.</li></ol>`;

  if (archive.length <= MAX_ATTACHMENT) {
    await sendMail({
      to: req.user.email, subject: 'Your TrustVault documents', title: 'Your documents are attached',
      body: `<p>${summary}.${esc(note)}</p><ul>${sizes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${howToOpen}`,
      attachments: [{ filename: `trustvault-${new Date().toISOString().slice(0, 10)}.zip`, content: archive }],
    });
  } else {
    const token = randomToken();
    await Export.create({ user: req.user._id, tokenHash: sha256(token), storedName: await storeFile(archive), expiresAt: Date.now() + 15 * 60e3 });
    await sendMail({
      to: req.user.email, subject: 'Your TrustVault documents are ready', title: 'Download link (one-time, 15 minutes)',
      body: `<p>${summary}. The ZIP is too large to attach, so use this one-time link. It expires in 15 minutes:</p>
        <p><a href="${config.appUrl}/api/public/export/${token}">Download my documents</a></p>${howToOpen}`,
    });
  }
  await audit(req, 'document.export', summary);
  res.json({ sentTo: maskEmail(req.user.email), summary: summary + note, sizes, before, after: archive.length, zipPassword: password });
});

export default r;
