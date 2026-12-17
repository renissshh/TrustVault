import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-shares-'));
const express = (await import('express')).default;
const { Share, Audit, Document } = await import('../src/models.js');
const { default: shareRoutes } = await import('../src/routes/shares.js');
const { default: config } = await import('../src/config.js');

test('revoking a share link: only your own, and the audit log names it once', async () => {
  // ponytail: stubbed models stand in for MongoDB; the e2e suite covers the real database.
  const share = { _id: 's1', owner: 'u1', recipient: 'hr@company.test', revoked: false, doc: { title: 'Degree certificate' } };
  const audits = [];
  const real = { findOneAndUpdate: Share.findOneAndUpdate, create: Audit.create };
  Share.findOneAndUpdate = (q, u) => ({
    populate: async () => {
      if (q._id !== share._id || q.owner !== share.owner) return null;
      const before = { ...share };
      Object.assign(share, u);
      return before; // like MongoDB's default: the document as it was before the update
    },
  });
  Audit.create = async (a) => { audits.push(a); };

  let me = 'u1';
  const app = express();
  app.use((req, res, next) => { req.user = { _id: me }; next(); });
  app.use(shareRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const revoke = (id) => fetch(`http://localhost:${server.address().port}/${id}`, { method: 'DELETE' }).then((r) => r.status);

  try {
    me = 'u2';
    assert.equal(await revoke('s1'), 404, "someone else's link is not found");
    assert.equal(share.revoked, false);
    assert.equal(audits.length, 0, 'and nothing is logged');

    me = 'u1';
    assert.equal(await revoke('s1'), 200);
    assert.equal(share.revoked, true);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'share.revoke');
    assert.equal(audits[0].detail, 'Degree certificate -> hr@company.test');

    assert.equal(await revoke('s1'), 200, 'revoking again is fine');
    assert.equal(audits.length, 1, 'but is logged only once');
    assert.equal(await revoke('nope'), 404);
  } finally {
    server.close();
    Object.assign(Share, { findOneAndUpdate: real.findOneAndUpdate });
    Audit.create = real.create;
  }
});

test('a share link whose email could not be sent is removed, not left "active"', async () => {
  // ponytail: stubbed models stand in for MongoDB; the email provider (Brevo) is a stubbed fetch that refuses.
  const shares = [];
  const audits = [];
  const real = { findOne: Document.findOne, create: Share.create, deleteOne: Share.deleteOne, audit: Audit.create, fetch: globalThis.fetch, brevo: config.brevoKey };
  Document.findOne = async (q) => (q.owner === 'u1' ? { _id: q._id, title: 'Degree certificate', status: 'verified' } : null);
  Share.create = async (s) => { const doc = { ...s, _id: 'new', maxViews: 3, expiresAt: new Date(s.expiresAt) }; shares.push(doc); return doc; };
  Share.deleteOne = async (q) => { const i = shares.findIndex((s) => s._id === q._id); if (i >= 0) shares.splice(i, 1); };
  Audit.create = async (a) => { audits.push(a); };
  let refuse = true;
  config.brevoKey = 'test-key';
  globalThis.fetch = (url, opts) => (String(url).startsWith('https://api.brevo.com')
    ? Promise.resolve(refuse ? new Response('invalid address', { status: 400 }) : new Response('{}', { status: 201 }))
    : real.fetch(url, opts));

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'u1', name: 'Asha' }; req.sess = { vaultUnlocked: true }; next(); });
  app.use(shareRoutes);
  app.use((err, req, res, next) => res.status(err.status || (err.code === 'EAUTH' ? 502 : 500)).json({ error: err.message }));
  const server = app.listen(0);
  const share = () => real.fetch(`http://localhost:${server.address().port}/`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ docId: 'a'.repeat(24), email: 'hr@company.test' }),
  }).then((r) => r.status);

  try {
    assert.equal(await share(), 502, 'the owner is told the email failed');
    assert.equal(shares.length, 0, 'and the link nobody received is gone');
    assert.equal(audits.length, 0, 'no "share.create" entry for it');

    refuse = false;
    assert.equal(await share(), 201);
    assert.equal(shares.length, 1, 'a sent link stays');
    assert.equal(audits[0].action, 'share.create');
  } finally {
    server.close();
    Document.findOne = real.findOne;
    Object.assign(Share, { create: real.create, deleteOne: real.deleteOne });
    Audit.create = real.audit;
    globalThis.fetch = real.fetch;
    config.brevoKey = real.brevo;
  }
});

test('a one-time export link is used up only after its ZIP was read, and only once', async () => {
  const { storeFile, sha256 } = await import('../src/lib/crypto.js');
  const { Export } = await import('../src/models.js');
  const { default: publicRoutes } = await import('../src/routes/public.js');
  // ponytail: stubbed Export model stands in for MongoDB; the files are real (encrypted, in a temp DATA_DIR).
  let rows = [];
  const tick = () => new Promise((r) => setImmediate(r)); // a DB round trip, so parallel requests interleave
  const real = { findOne: Export.findOne, findOneAndDelete: Export.findOneAndDelete };
  Object.assign(Export, {
    findOne: async (q) => { await tick(); return rows.find((r) => r.tokenHash === q.tokenHash && r.expiresAt > q.expiresAt.$gt) ?? null; },
    findOneAndDelete: async (q) => { await tick(); const row = rows.find((r) => r._id === q._id); rows = rows.filter((r) => r !== row); return row ?? null; },
  });
  const app = express();
  app.use(publicRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const get = (token) => fetch(`http://localhost:${server.address().port}/export/${token}`)
    .then(async (r) => ({ status: r.status, body: Buffer.from(await r.arrayBuffer()) }));

  try {
    rows = [{ _id: 'e1', tokenHash: sha256('broken'), storedName: 'missing.enc', expiresAt: new Date(Date.now() + 60e3) }];
    assert.equal((await get('broken')).status, 500, 'the ZIP cannot be read');
    assert.equal(rows.length, 1, 'so the link is not used up');

    rows = [{ _id: 'e2', tokenHash: sha256('good'), storedName: await storeFile(Buffer.from('zip bytes')), expiresAt: new Date(Date.now() + 60e3) }];
    const both = await Promise.all([get('good'), get('good')]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 410], 'two parallel downloads: only one gets the file');
    assert.equal(both.find((r) => r.status === 200).body.toString(), 'zip bytes');
    assert.equal((await get('good')).status, 410, 'used link');
    const stored = () => fs.readdirSync(path.join(process.env.DATA_DIR, 'storage')).length;
    for (let i = 0; i < 20 && stored(); i++) await new Promise((r) => setTimeout(r, 25)); // deleted after sending
    assert.equal(stored(), 0, 'the ZIP file is deleted after the download');

    rows = [{ _id: 'e3', tokenHash: sha256('old'), storedName: 'x.enc', expiresAt: new Date(Date.now() - 1000) }];
    assert.equal((await get('old')).status, 410, 'expired link');
  } finally {
    server.close();
    Object.assign(Export, real);
  }
});
