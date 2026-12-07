// Background jobs, every 6 hours: re-run interrupted document checks, document-expiry reminders, cleanup of old export ZIPs
// and the daily ledger anchor (when ANCHOR_BUCKET is set).
import { Document, Export } from './models.js';
import { removeFile, openDocument, decryptText } from './lib/crypto.js';
import { sendMail } from './lib/mail.js';
import { esc } from './lib/util.js';
import { log } from './lib/log.js';
import { checkInBackground } from './routes/documents.js';
import { anchorLedger } from './lib/ledger.js';

const BOOT = new Date();

// Checks run inside the API process after the upload reply, so a check still "running" from before this process
// started was cut off by a restart or crash and would show "Checking..." forever. Re-run it from the stored file
// (front + back uploads are checked as the merged file, like a re-type). One at a time: OCR is heavy.
// ponytail: assumes one API process. With QUEUE=sqs a document still waiting on the queue when the API restarts is
// checked twice (here and by the worker); the result is the same, it only costs one extra OCR run.
export async function recheckStale(before = BOOT) {
  const stale = await Document.find({ 'autoCheck.state': 'running', updatedAt: { $lt: before } });
  for (const doc of stale) await checkStored(doc);
  return stale.length;
}

// Runs the checks on the stored file. Used by the re-runs above and by the queue worker (src/worker.js).
export async function checkStored(doc) {
  try {
    const buf = await openDocument(doc);
    const duplicate = await Document.exists({ sha256: doc.sha256, _id: { $ne: doc._id } });
    await checkInBackground(doc, [{ buf, mime: doc.mime }], doc.numberEnc ? decryptText(doc.numberEnc) : '', duplicate);
  } catch (e) { // file missing or modified (openDocument flags it as tampered): stop retrying it every run
    log.error({ docId: String(doc._id), err: e.message }, 'Re-check of a document failed');
    await doc.updateOne({ autoCheck: { state: 'failed', score: 0, checks: [] } });
  }
}

// One queue message = { docId }. A malformed id, a deleted document, or one whose check already finished (SQS can
// deliver a message twice) is skipped, so the message is deleted instead of coming back forever.
export async function handleCheckJob({ docId } = {}) {
  const doc = /^[a-f\d]{24}$/i.test(String(docId)) && await Document.findById(docId);
  if (doc?.autoCheck?.state === 'running') await checkStored(doc);
}

// One reminder that cannot be sent (a refused address, an SMTP outage) is logged and tried again next run; it must not
// stop the reminders after it.
async function remindExpiring() {
  const soon = new Date(Date.now() + 30 * 864e5);
  const expiring = await Document.find({ expiryDate: { $lte: soon }, reminded: { $ne: true } }).populate('owner', 'name email');
  for (const doc of expiring) {
    try {
      await sendMail({
        to: doc.owner.email, subject: `Reminder: ${doc.title} expires soon`, title: 'Document expiry reminder',
        body: `<p>Hi ${esc(doc.owner.name)}, your <b>${esc(doc.title)}</b> expires on <b>${doc.expiryDate.toDateString()}</b>.</p>
          <p>Renew it and upload the new copy to keep your vault verified.</p>`,
      });
      await doc.updateOne({ reminded: true });
    } catch (err) {
      log.error({ err, docId: String(doc._id) }, 'Expiry reminder failed');
    }
  }
}

// The steps are independent: a failing one is logged and the others still run, so an email problem cannot leave
// expired export ZIPs on storage or skip the day's ledger anchor.
export async function run() {
  const steps = { remindExpiring, removeExports: () => removeExports({ expiresAt: { $lt: new Date() } }), anchorLedger };
  for (const [step, fn] of Object.entries(steps)) {
    await fn().catch((err) => log.error({ err, step }, 'Background job step failed'));
  }
}

// Deletes export ZIPs, file and record: expired ones on every run, and all of a user's when the account is deleted.
export async function removeExports(query) {
  for (const exp of await Export.find(query)) {
    await removeFile(exp.storedName);
    await exp.deleteOne();
  }
}

export function startJobs() {
  const safeRun = () => Promise.all([recheckStale(), run()].map((p) => p.catch((e) => log.error({ err: e }, 'Background job failed'))));
  setTimeout(safeRun, 10e3);
  setInterval(safeRun, 6 * 3600e3);
}
