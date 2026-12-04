import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
const express = (await import('express')).default;
const { Share, Audit } = await import('../src/models.js');
const { default: shareRoutes } = await import('../src/routes/shares.js');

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
