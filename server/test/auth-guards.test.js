import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
const bcrypt = (await import('bcryptjs')).default;
const { User } = await import('../src/models.js');
const { checkPin, requireVault, requireStepUp, requireRole } = await import('../src/middleware/auth.js');

// ponytail: plain objects with a save() counter stand in for the mongoose user, and `stored` for its database row
// ($inc is applied in one step, like MongoDB does); the e2e suite covers the real database.
const stored = new Map();
User.findByIdAndUpdate = async (id, { $inc }) => {
  await new Promise((done) => setImmediate(done)); // let parallel requests interleave, as they do over the network
  const row = stored.get(id);
  row.pinFails += $inc.pinFails;
  return { pinFails: row.pinFails };
};
User.updateOne = async ({ _id }, set) => Object.assign(stored.get(_id), set);

const pinHash = await bcrypt.hash('246810', 4);
let nextId = 0;
const userWithPin = (extra = {}) => {
  const user = { _id: `u${(nextId += 1)}`, vaultPinHash: pinHash, pinFails: 0, saves: 0, save() { this.saves += 1; }, ...extra };
  stored.set(user._id, { pinFails: user.pinFails });
  return user;
};
const rejects = (promise, status, text) => assert.rejects(promise, (err) => err.status === status && text.test(err.message));

test('vault PIN: five wrong tries lock it for 15 minutes, and the lock refuses even the right PIN', async () => {
  const user = userWithPin();
  for (let left = 4; left >= 1; left -= 1) await rejects(checkPin(user, '000000'), 403, new RegExp(`${left} attempt\\(s\\) left`));
  const before = Date.now();
  await rejects(checkPin(user, '000000'), 403, /locked for 15 minutes/);
  assert.equal(user.pinFails, 0, 'the counter restarts for after the lock');
  assert.ok(Math.abs(user.pinLockedUntil - (before + 15 * 60e3)) < 5000);
  await rejects(checkPin(user, '246810'), 423, /Try again in 15 minutes/);

  assert.ok(stored.get(user._id).pinLockedUntil > new Date(), 'the lock is in the database, not only in memory');

  user.pinLockedUntil = new Date(Date.now() - 1000); // lock ran out
  await checkPin(user, '246810');
});

test('vault PIN: wrong guesses sent in parallel each count, so a burst cannot skip the lock', async () => {
  const user = userWithPin();
  // every request in the burst loaded its own copy of the user before any of them was counted
  const burst = Array.from({ length: 8 }, () => checkPin({ ...user }, '000000').catch((err) => err.message));
  const messages = await Promise.all(burst);
  assert.ok(messages.some((m) => /locked for 15 minutes/.test(m)), messages.join(' | '));
  assert.ok(stored.get(user._id).pinLockedUntil > new Date());
});

test('vault PIN: a right PIN clears earlier wrong tries, and saves only when there was something to clear', async () => {
  const user = userWithPin({ pinFails: 3 });
  await checkPin(user, '246810');
  assert.equal(user.pinFails, 0);
  assert.equal(user.saves, 1);
  await checkPin(user, '246810');
  assert.equal(user.saves, 1, 'no database write for a clean unlock');
});

test('vault PIN: no PIN set, or a missing, empty or near-miss PIN never unlock', async () => {
  await rejects(checkPin({ pinFails: 0, save() {} }, '246810'), 400, /Set your vault PIN first/);
  for (const pin of [undefined, null, '', 246810.5, '2468100']) {
    await rejects(checkPin(userWithPin(), pin), 403, /Wrong vault PIN/);
  }
});

test('requireVault asks for the PIN once per session, then remembers the unlock', async () => {
  const sess = { vaultUnlocked: false, saved: 0, save() { this.saved += 1; } };
  const user = userWithPin();
  await rejects(requireVault({ sess, user, body: {} }), 403, /vault is locked/);
  await requireVault({ sess, user, body: { pin: '246810' } });
  assert.equal(sess.vaultUnlocked, true);
  assert.equal(sess.saved, 1);
  await requireVault({ sess, user, body: {} }); // no PIN needed again in this session
});

test('requireStepUp passes only inside the security-check window', () => {
  const at = (ms) => ({ sess: { elevatedUntil: ms === null ? undefined : new Date(Date.now() + ms) } });
  assert.doesNotThrow(() => requireStepUp(at(60e3)));
  for (const req of [at(-1000), at(null)]) assert.throws(() => requireStepUp(req), (err) => err.status === 403 && err.code === 'STEP_UP');
});

test('requireRole lets listed roles through and answers 403 to everyone else', () => {
  const guard = requireRole('admin', 'faculty');
  const run = (role) => {
    let passed = false, status;
    guard({ user: { role } }, { status(s) { status = s; return { json() {} }; } }, () => { passed = true; });
    return passed || status;
  };
  assert.equal(run('admin'), true);
  assert.equal(run('faculty'), true);
  assert.equal(run('student'), 403);
  assert.equal(run(undefined), 403);
});
