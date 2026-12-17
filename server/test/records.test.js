import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
const express = (await import('express')).default;
const { User, AccessRequest, Audit } = await import('../src/models.js');
const { isDocType } = await import('../src/routes/documents.js');
const { default: recordRoutes, batchOf } = await import('../src/routes/records.js');

test('isDocType accepts only the listed types, as strings', () => {
  for (const t of ['pan', 'aadhaar', 'license', 'class10', 'class12', 'marksheet', 'certificate', 'other']) assert.equal(isDocType(t), true, t);
  // TYPE_LABELS[t] is truthy for every one of these, so a plain lookup let them through
  for (const t of ['constructor', 'toString', '__proto__', 'hasOwnProperty', ['pan'], { toString: () => 'pan' }]) {
    assert.equal(isDocType(t), false, String(t));
  }
  for (const t of [undefined, null, '', 'PAN', 1]) assert.equal(isDocType(t), false, String(t));
});

test('batch codes: "26", "26 mx" and "26MX" mean 26MX; anything else is a 400', () => {
  for (const g of ['26', '26 mx', '26MX', ' 2 6 M X ']) assert.equal(batchOf(g), '26MX', g);
  // String() threw a 500 for { toString: 1 } in a batch request body
  for (const g of ['26MXX', 'MX', '', undefined, { toString: 1 }, ['26'], 26]) {
    assert.throws(() => batchOf(g), { status: 400 }, JSON.stringify(g));
  }
});

test('a faculty request keeps only real document types and refuses one with none', async () => {
  // ponytail: stubbed models stand in for MongoDB; the e2e suite covers the real database.
  const student = { _id: 's1', id: 's1', name: 'Asha', email: 'asha@trustvault.demo', role: 'student' };
  const created = [];
  const real = { findOne: User.findOne, create: AccessRequest.create, audit: Audit.create };
  User.findOne = async (q) => (q._id === 's1' ? student : null);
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
    AccessRequest.create = real.create;
    Audit.create = real.audit;
  }
});

test('the database allows one pending request per faculty member and student', () => {
  const index = AccessRequest.schema.indexes().find(([keys]) => keys.verifier === 1 && keys.student === 1);
  assert.ok(index, 'compound index declared');
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, { status: 'pending' }, 'answered requests do not block a new one');
});

// ponytail: stubbed models stand in for MongoDB; the stubs reject a second pending request like the unique index does.
async function withRecords(students, run) {
  const pending = new Set();
  const audits = [];
  const duplicate = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
  const real = { findOne: User.findOne, find: User.find, arFind: AccessRequest.find, create: AccessRequest.create, insertMany: AccessRequest.insertMany, audit: Audit.create };
  User.findOne = async (q) => students.find((s) => s._id === q._id) ?? null;
  User.find = async () => students;
  AccessRequest.find = async () => []; // the batch route's pre-check sees nothing pending: the race window
  AccessRequest.create = async (a) => {
    await new Promise((r) => setImmediate(r)); // let a parallel request reach create() too
    const key = `${a.verifier}:${a.student}`;
    if (pending.has(key)) throw duplicate();
    pending.add(key);
    return a;
  };
  AccessRequest.insertMany = async (rows, options) => {
    assert.equal(options?.ordered, false, 'one duplicate must not stop the rest of the batch');
    const inserted = rows.filter((a) => !pending.has(`${a.verifier}:${a.student}`));
    inserted.forEach((a) => pending.add(`${a.verifier}:${a.student}`));
    if (inserted.length < rows.length) throw Object.assign(duplicate(), { insertedDocs: inserted });
    return inserted;
  };
  Audit.create = async (a) => { audits.push(a); };

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'f1', id: 'f1', name: 'Dr. Rao', role: 'verifier' }; next(); });
  app.use(recordRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const post = (url, body) => fetch(`http://localhost:${server.address().port}${url}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    await run({ post, audits, pending });
  } finally {
    server.close();
    Object.assign(User, { findOne: real.findOne, find: real.find });
    Object.assign(AccessRequest, { find: real.arFind, create: real.create, insertMany: real.insertMany });
    Audit.create = real.audit;
  }
}

const demoStudent = (n) => ({ _id: `s${n}`, id: `s${n}`, name: `Student ${n}`, email: `s${n}@trustvault.demo`, role: 'student', studentId: `26MX00${n}` });

test('a double-clicked document request is stored, audited and emailed once', async () => {
  await withRecords([demoStudent(1)], async ({ post, audits }) => {
    const statuses = await Promise.all([1, 2].map(() => post('/students/s1/request', { types: ['pan'] }).then((r) => r.status)));
    assert.deepEqual(statuses.sort(), [201, 409]);
    assert.equal(audits.length, 1, 'one audit entry, so one email');
  });
});

test('a batch request skips a student who got a pending request in the meantime and emails the rest', async () => {
  await withRecords([demoStudent(1), demoStudent(2), demoStudent(3)], async ({ post, audits, pending }) => {
    pending.add('f1:s2'); // stored by a parallel request after this one's pre-check
    const res = await post('/batch-request', { group: '26MX', types: ['pan'] });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { group: '26MX', sent: 2, skipped: 1 });
    assert.deepEqual(audits.map((a) => a.subject).sort(), ['s1', 's3'], 'only the stored requests are audited and emailed');
  });
});
