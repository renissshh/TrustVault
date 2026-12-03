import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
const express = (await import('express')).default;
const { User, AccessRequest, Audit } = await import('../src/models.js');
const { isDocType } = await import('../src/routes/documents.js');
const { default: recordRoutes } = await import('../src/routes/records.js');

test('isDocType accepts only the listed types, as strings', () => {
  for (const t of ['pan', 'aadhaar', 'license', 'class10', 'class12', 'marksheet', 'certificate', 'other']) assert.equal(isDocType(t), true, t);
  // TYPE_LABELS[t] is truthy for every one of these, so a plain lookup let them through
  for (const t of ['constructor', 'toString', '__proto__', 'hasOwnProperty', ['pan'], { toString: () => 'pan' }]) {
    assert.equal(isDocType(t), false, String(t));
  }
  for (const t of [undefined, null, '', 'PAN', 1]) assert.equal(isDocType(t), false, String(t));
});

test('a faculty request keeps only real document types and refuses one with none', async () => {
  // ponytail: stubbed models stand in for MongoDB; the e2e suite covers the real database.
  const student = { _id: 's1', id: 's1', name: 'Asha', email: 'asha@trustvault.demo', role: 'student' };
  const created = [];
  const real = { findOne: User.findOne, exists: AccessRequest.exists, create: AccessRequest.create, audit: Audit.create };
  User.findOne = async (q) => (q._id === 's1' ? student : null);
  AccessRequest.exists = async () => null;
  AccessRequest.create = async (a) => { created.push(a); };
  Audit.create = async () => {};

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'f1', id: 'f1', name: 'Dr. Rao', role: 'verifier' }; next(); });
  app.use(recordRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const ask = (types) => fetch(`http://localhost:${server.address().port}/students/s1/request`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ types }),
  }).then((r) => r.status);

  try {
    assert.equal(await ask(['constructor', 'toString']), 400, 'no real type: refused');
    assert.equal(await ask([['pan']]), 400, 'a nested array is not "pan"');
    assert.equal(created.length, 0, 'nothing stored for refused requests');

    assert.equal(await ask(['pan', 'constructor', 'pan', 'class12']), 201);
    assert.deepEqual(created[0].types, ['pan', 'class12'], 'unknown names dropped, duplicates removed');
  } finally {
    server.close();
    Object.assign(User, { findOne: real.findOne });
    Object.assign(AccessRequest, { exists: real.exists, create: real.create });
    Audit.create = real.audit;
  }
});
