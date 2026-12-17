// Time-limited share links. The recipient must also prove they own the email (OTP).
import { Router } from 'express';
import config from '../config.js';
import { Document, Share } from '../models.js';
import { sha256, randomToken } from '../lib/crypto.js';
import { sendMail } from '../lib/mail.js';
import { httpError, audit, esc, objectId, text } from '../lib/util.js';
import { requireVault } from '../middleware/auth.js';

const r = Router();

r.get('/', async (req, res) => {
  const shares = await Share.find({ owner: req.user._id }).sort({ createdAt: -1 }).populate('doc', 'title');
  res.json(shares.map((s) => ({
    id: s.id, title: s.doc?.title ?? '(deleted)', recipient: s.recipient, expiresAt: s.expiresAt, views: s.views, maxViews: s.maxViews,
    status: s.revoked ? 'revoked' : s.expiresAt < new Date() ? 'expired' : s.views >= s.maxViews ? 'used up' : 'active',
  })));
});

r.post('/', async (req, res) => {
  const { docId, hours = 24 } = req.body ?? {};
  const email = text(req.body?.email);
  const doc = await Document.findOne({ _id: objectId(docId), owner: req.user._id });
  if (!doc) throw httpError(404, 'Document not found.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Enter a valid recipient email.');
  await requireVault(req);

  const token = randomToken();
  const share = await Share.create({
    doc: doc._id, owner: req.user._id, recipient: email.toLowerCase(), tokenHash: sha256(token),
    expiresAt: Date.now() + Math.min(Math.max(Number(hours) || 24, 1), 168) * 3600e3,
  });
  await sendMail({
    to: share.recipient, subject: `${req.user.name} shared a document with you`, title: 'A document was shared with you',
    body: `<p><b>${esc(req.user.name)}</b> shared <b>${esc(doc.title)}</b> (status: ${doc.status}) with you via TrustVault.</p>
      <p><a href="${config.appUrl}/share/${token}">Open the document</a></p>
      <p>The link works until ${share.expiresAt.toUTCString()} and up to ${share.maxViews} views. You will receive a code by email to open it.</p>`,
  }).catch(async (err) => {
    // The token exists only in this email: if it was not sent, nobody has the link, so it must not stay in the
    // owner's list as "active". The error still reaches the owner (502 "could not send email").
    await Share.deleteOne({ _id: share._id });
    throw err;
  });
  await audit(req, 'share.create', `${doc.title} -> ${share.recipient}`);
  res.status(201).json({ ok: true });
});

// The audit entry names the document and recipient, and is written only when a link really changed from active to
// revoked: someone else's id is a 404, and revoking twice logs once.
r.delete('/:id', async (req, res) => {
  const before = await Share.findOneAndUpdate({ _id: req.params.id, owner: req.user._id }, { revoked: true }).populate('doc', 'title');
  if (!before) throw httpError(404, 'Share link not found.');
  if (!before.revoked) await audit(req, 'share.revoke', `${before.doc?.title ?? '(deleted)'} -> ${before.recipient}`);
  res.json({ ok: true });
});

export default r;
