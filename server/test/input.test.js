import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
const express = (await import('express')).default;
const cookieParser = (await import('cookie-parser')).default;
const jwt = (await import('jsonwebtoken')).default;
const { Document, Session } = await import('../src/models.js');
const { text } = await import('../src/lib/util.js');
const { default: authRoutes } = await import('../src/routes/auth.js');
const { default: shareRoutes } = await import('../src/routes/shares.js');

test('text keeps strings and turns everything else into an empty string', () => {
  assert.equal(text('Passw0rd1'), 'Passw0rd1');
  assert.equal(text(''), '');
  for (const v of [['Passw0rd1'], { a: 1 }, 123456, true, null, undefined]) assert.equal(text(v), '', JSON.stringify(v));
});

// An array passes a regex check (["123456"] becomes "123456"), so before the fix these requests got past
// validation and crashed in .trim() or bcrypt with a 500. Each must now be a plain 400.
test('arrays in text fields are refused with a 400, not a server error', async () => {
  // ponytail: stubbed models instead of MongoDB. The session just passed the security check (step-up).
  const user = { _id: 'u1', id: 'u1', name: 'Asha', role: 'student', passwordHash: '$2b$04$abcdefghijklmnopqrstuuJ2s5hY3KcI5U5mJ0fC4xTq1bNgqE9yW' };
  const session = { id: 's1', user, expiresAt: new Date(Date.now() + 60e3), elevatedUntil: new Date(Date.now() + 60e3) };
  const real = { findOne: Document.findOne, findById: Session.findById };
  Document.findOne = async () => ({ _id: 'd1', title: 'PAN Card' });
  Session.findById = () => ({ populate: async () => session });
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/shares', (req, res, next) => { req.user = user; req.sess = session; next(); });
  app.use('/auth', authRoutes);
  app.use('/shares', shareRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  const post = (path, body) => fetch(`http://localhost:${server.address().port}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: `tv_sid=${jwt.sign({ sid: 's1' }, process.env.JWT_SECRET)}` }, body: JSON.stringify(body),
  }).then((r) => r.status);

  try {
    const signUp = { name: 'Asha', email: 'asha@example.com', password: 'Passw0rd1', consent: true };
    assert.equal(await post('/auth/register', { ...signUp, name: ['Asha'] }), 400, 'name');
    assert.equal(await post('/auth/register', { ...signUp, email: ['asha@example.com'] }), 400, 'email');
    assert.equal(await post('/auth/register', { ...signUp, password: ['Passw0rd1'] }), 400, 'password');
    assert.equal(await post('/auth/vault-pin', { pin: ['482915'] }), 400, 'vault PIN');
    assert.equal(await post('/auth/password', { next: ['Passw0rd1'] }), 400, 'new password');
    assert.equal(await post('/shares', { docId: 'a'.repeat(24), email: ['friend@example.com'] }), 400, 'share recipient');
  } finally {
    server.close();
    Object.assign(Document, { findOne: real.findOne });
    Object.assign(Session, { findById: real.findById });
  }
});
