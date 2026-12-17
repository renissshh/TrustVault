import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-admin-')); // invitation emails land here
const express = (await import('express')).default;
const { User, Session, Audit, Invite } = await import('../src/models.js');
const { default: adminRoutes } = await import('../src/routes/admin.js');
const { default: config } = await import('../src/config.js');

test('changing a role needs a fresh security check and signs the person out everywhere', async () => {
  // ponytail: stubbed models stand in for MongoDB; the e2e suite covers the real database.
  const target = { _id: 'u2', email: 'rahul@demo.test', role: 'student' };
  const calls = { update: [], revoke: [], audit: [] };
  const real = { findByIdAndUpdate: User.findByIdAndUpdate, updateMany: Session.updateMany, create: Audit.create };
  User.findByIdAndUpdate = async (id, u) => { calls.update.push(u); const before = { ...target }; Object.assign(target, u); return id === 'u2' ? before : null; };
  Session.updateMany = async (q, u) => { calls.revoke.push([q, u]); };
  Audit.create = async (a) => { calls.audit.push(a); };

  let elevatedUntil = null;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'u1', id: 'u1', role: 'admin' }; req.sess = { elevatedUntil }; next(); });
  app.use(adminRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message, code: err.code }));
  const server = app.listen(0);
  const patch = (id, role) => fetch(`http://localhost:${server.address().port}/users/${id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role }),
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));

  try {
    let r = await patch('u2', 'admin');
    assert.equal(r.status, 403);
    assert.equal(r.code, 'STEP_UP');
    assert.equal(calls.update.length, 0, 'nothing changes without the security check');

    elevatedUntil = new Date(Date.now() + 60e3);
    r = await patch('u2', 'admin');
    assert.equal(r.status, 200);
    assert.equal(target.role, 'admin');
    assert.deepEqual(calls.revoke, [[{ user: 'u2' }, { revoked: true }]], "the person's sessions are revoked");
    assert.match(calls.audit[0].detail, /student -> admin/);

    r = await patch('u2', 'admin');
    assert.equal(r.status, 200);
    assert.equal(calls.revoke.length, 1, 'the same role again signs nobody out');

    assert.equal((await patch('u1', 'student')).status, 400, 'no changing your own role');
    assert.equal((await patch('u3', 'admin')).status, 404);
  } finally {
    server.close();
    Object.assign(User, { findByIdAndUpdate: real.findByIdAndUpdate });
    Session.updateMany = real.updateMany;
    Audit.create = real.create;
  }
});

test('inviting an admin needs the same fresh security check as making someone admin', async () => {
  // ponytail: stubbed models stand in for MongoDB; the e2e suite covers the real database.
  const created = [];
  const real = { exists: User.exists, updateMany: Invite.updateMany, create: Invite.create, audit: Audit.create };
  User.exists = async () => null;
  Invite.updateMany = async () => {};
  Invite.create = async (i) => { created.push(i); return { ...i, id: 'i1', populate: async function () { return this; } }; };
  Audit.create = async () => {};

  let elevatedUntil = null;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'u1', id: 'u1', name: 'Priya', role: 'admin' }; req.sess = { elevatedUntil }; next(); });
  app.use(adminRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message, code: err.code }));
  const server = app.listen(0);
  const invite = (email, role) => fetch(`http://localhost:${server.address().port}/invites`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, role }),
  }).then(async (r) => ({ ...(await r.json()), status: r.status })); // the invitation has a status field of its own

  try {
    let r = await invite('new-admin@college.test', 'admin');
    assert.equal(r.status, 403);
    assert.equal(r.code, 'STEP_UP');
    assert.equal(created.length, 0, 'no invitation without the security check');

    assert.equal((await invite('rao@college.test', 'verifier')).status, 201, 'faculty invitations need no extra check');

    elevatedUntil = new Date(Date.now() + 60e3);
    r = await invite('new-admin@college.test', 'admin');
    assert.equal(r.status, 201);
    assert.deepEqual(created.map((i) => i.role), ['verifier', 'admin']);
  } finally {
    server.close();
    User.exists = real.exists;
    Object.assign(Invite, { updateMany: real.updateMany, create: real.create });
    Audit.create = real.audit;
  }
});

test('an invitation whose email could not be sent is removed, and the older link keeps working', async () => {
  // ponytail: stubbed models stand in for MongoDB; the email provider (Brevo) is a stubbed fetch that refuses.
  const invites = [{ _id: 'old', email: 'rao@college.test', usedAt: null, revoked: false }];
  const audits = [];
  const real = { exists: User.exists, updateMany: Invite.updateMany, create: Invite.create, deleteOne: Invite.deleteOne, audit: Audit.create, fetch: globalThis.fetch, brevo: config.brevoKey };
  const matches = (i, q) => i.email === q.email && i.usedAt === q.usedAt && i.revoked === q.revoked && i._id !== q._id.$ne;
  User.exists = async () => null;
  Invite.create = async (i) => { const doc = { ...i, _id: `new${invites.length}`, usedAt: null, revoked: false, populate: async function () { return this; } }; invites.push(doc); return doc; };
  Invite.deleteOne = async (q) => { invites.splice(invites.findIndex((i) => i._id === q._id), 1); };
  Invite.updateMany = async (q, u) => { invites.filter((i) => matches(i, q)).forEach((i) => Object.assign(i, u)); };
  Audit.create = async (a) => { audits.push(a); };
  let refuse = true;
  config.brevoKey = 'test-key';
  globalThis.fetch = (url, opts) => (String(url).startsWith('https://api.brevo.com')
    ? Promise.resolve(refuse ? new Response('invalid address', { status: 400 }) : new Response('{}', { status: 201 }))
    : real.fetch(url, opts));

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'u1', id: 'u1', name: 'Priya', role: 'admin' }; req.sess = {}; next(); });
  app.use(adminRoutes);
  app.use((err, req, res, next) => res.status(err.status || (err.code === 'EAUTH' ? 502 : 500)).json({ error: err.message }));
  const server = app.listen(0);
  const invite = () => real.fetch(`http://localhost:${server.address().port}/invites`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'rao@college.test', role: 'verifier' }),
  }).then((r) => r.status);

  try {
    assert.equal(await invite(), 502, 'the admin is told the email failed');
    assert.deepEqual(invites.map((i) => [i._id, i.revoked]), [['old', false]], 'the unsent invitation is gone, the old link still works');
    assert.equal(audits.length, 0, 'no "invite.create" entry for it');

    refuse = false;
    assert.equal(await invite(), 201);
    assert.deepEqual(invites.map((i) => [i._id, i.revoked]), [['old', true], ['new1', false]], 'a sent invitation replaces the old link');
    assert.equal(audits[0].action, 'invite.create');
  } finally {
    server.close();
    User.exists = real.exists;
    Object.assign(Invite, { updateMany: real.updateMany, create: real.create, deleteOne: real.deleteOne });
    Audit.create = real.audit;
    globalThis.fetch = real.fetch;
    config.brevoKey = real.brevo;
  }
});

test('resetting someone\'s 2FA needs a fresh security check, then signs them out everywhere', async () => {
  // ponytail: stubbed models stand in for MongoDB; the e2e suite covers the real database.
  const calls = { update: [], revoke: [], audit: [] };
  const real = { findByIdAndUpdate: User.findByIdAndUpdate, updateMany: Session.updateMany, create: Audit.create };
  User.findByIdAndUpdate = async (id, u) => { calls.update.push(u); return id === 'u2' ? { _id: 'u2', email: 'rahul@demo.test' } : null; };
  Session.updateMany = async (q, u) => { calls.revoke.push([q, u]); };
  Audit.create = async (a) => { calls.audit.push(a); };

  let elevatedUntil = new Date(Date.now() - 1000); // a security check that ran out
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { _id: 'u1', id: 'u1', role: 'admin' }; req.sess = { elevatedUntil }; next(); });
  app.use(adminRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message, code: err.code }));
  const server = app.listen(0);
  const reset = (id) => fetch(`http://localhost:${server.address().port}/users/${id}/reset-2fa`, { method: 'POST' })
    .then(async (r) => ({ status: r.status, ...(await r.json()) }));

  try {
    let r = await reset('u2');
    assert.equal(r.status, 403);
    assert.equal(r.code, 'STEP_UP');
    assert.equal(calls.update.length, 0, 'the second factor stays without the security check');
    assert.equal(calls.audit.length, 0);

    elevatedUntil = new Date(Date.now() + 60e3);
    r = await reset('u2');
    assert.equal(r.status, 200);
    assert.equal(calls.update[0].totpEnabled, false);
    assert.deepEqual(calls.revoke, [[{ user: 'u2' }, { revoked: true }]], "the person's sessions are revoked");
    assert.equal(calls.audit[0].action, 'user.reset-2fa');
    assert.equal((await reset('u3')).status, 404);
  } finally {
    server.close();
    Object.assign(User, { findByIdAndUpdate: real.findByIdAndUpdate });
    Session.updateMany = real.updateMany;
    Audit.create = real.create;
  }
});

test('health check: 200 when MongoDB answers a ping, 503 when it fails, is missing or hangs', async () => {
  const { health } = await import('../src/routes/health.js');
  const call = async (conn) => {
    const out = {};
    const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; out.status ??= 200; } };
    await health(conn)({}, res);
    return out;
  };
  const conn = (ping) => ({ db: { admin: () => ({ ping }) } });
  assert.deepEqual(await call(conn(async () => ({ ok: 1 }))), { status: 200, body: { ok: true, db: 'up' } });
  assert.equal((await call(conn(async () => { throw new Error('down'); }))).status, 503);
  assert.equal((await call({ db: undefined })).status, 503, 'not connected yet');
  const started = Date.now();
  assert.equal((await call(conn(() => new Promise(() => {})))).status, 503, 'a ping that never returns');
  assert.ok(Date.now() - started < 3000);
});
