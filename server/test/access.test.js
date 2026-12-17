import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-access-'));
const express = (await import('express')).default;
const { AccessRequest, Audit } = await import('../src/models.js');
const { default: accessRoutes } = await import('../src/routes/access.js');

// ponytail: stubbed models stand in for MongoDB; the e2e suite covers the real database.
// Each findOne hands out its own copy (like separate requests do), and updateOne only matches the given status.
async function withApp(request, run, { readers = 1 } = {}) {
  const audits = [];
  const real = { findOne: AccessRequest.findOne, updateOne: AccessRequest.updateOne, create: Audit.create };
  let reads = 0;
  let release;
  const allRead = new Promise((r) => { release = r; });
  AccessRequest.findOne = (q) => ({
    populate: async () => {
      if (q._id !== request._id || q.student !== request.student) return null;
      const copy = structuredClone(request);
      if (++reads >= readers) release();
      await allRead; // every parallel answer has read the request before any of them writes
      return copy;
    },
  });
  AccessRequest.updateOne = async (q, u) => {
    if (q._id !== request._id || q.status !== request.status) return { modifiedCount: 0 };
    Object.assign(request, u.$set);
    return { modifiedCount: 1 };
  };
  Audit.create = async (a) => { audits.push(a); };

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: req.get('x-user'), name: 'Asha' }; next(); });
  app.use(accessRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const answer = (body, user = 'stu1') => fetch(`http://localhost:${server.address().port}/r1`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-user': user }, body: JSON.stringify(body),
  }).then((r) => r.status);
  try {
    await run(answer, audits);
  } finally {
    server.close();
    Object.assign(AccessRequest, { findOne: real.findOne, updateOne: real.updateOne });
    Audit.create = real.create;
  }
}

const pending = () => ({ _id: 'r1', student: 'stu1', status: 'pending', types: ['pan', 'aadhaar'], granted: [],
  verifier: { name: 'Dr. Rao', email: 'rao@college.test' } });

test('approve and deny sent at once: only one answer wins, is audited and is final', async () => {
  const request = pending();
  await withApp(request, async (answer, audits) => {
    const statuses = await Promise.all([answer({ decision: 'approve' }), answer({ decision: 'deny' })]);
    assert.deepEqual(statuses.toSorted(), [200, 400], 'the second answer is refused');
    assert.equal(audits.length, 1, 'and only the winner is logged');
    assert.equal(audits[0].action, `access.${request.status}`, 'the log matches the stored status');
  }, { readers: 2 });
});

test('approving some types, then revoking; answers for others or twice are refused', async () => {
  const request = pending();
  await withApp(request, async (answer, audits) => {
    assert.equal(await answer({ decision: 'approve' }, 'stu2'), 404, "someone else's request is not found");
    assert.equal(await answer({ decision: 'approve', types: ['pan', 'passport'] }), 200);
    assert.equal(request.status, 'approved');
    assert.deepEqual(request.granted, ['pan'], 'only requested types can be granted');
    assert.ok(request.expiresAt > new Date());
    assert.equal(await answer({ decision: 'deny' }), 400, 'an answered request cannot be denied');
    assert.equal(await answer({ decision: 'revoke' }), 200);
    assert.equal(request.status, 'revoked');
    assert.equal(await answer({ decision: 'revoke' }), 400, 'or revoked twice');
    assert.deepEqual(audits.map((a) => a.action), ['access.approved', 'access.revoked']);
  });
});
