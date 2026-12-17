import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trustvault-core-')); // dev mail from sendOtp lands here
const { numberIsValid, maskNumber, normalizeNumber, detectType, textHasNumber } = await import('../src/lib/verify.js');
const { encrypt, decrypt, sha256 } = await import('../src/lib/crypto.js');
const { sniffType } = await import('../src/lib/files.js');

test('PAN format', () => {
  assert.equal(numberIsValid('pan', 'ABCPE1234F'), true);
  assert.equal(numberIsValid('pan', 'ABCXE1234F'), false); // X is not a valid holder type
  assert.equal(numberIsValid('pan', 'ABC1234567'), false);
});

test('Aadhaar Verhoeff checksum', () => {
  assert.equal(numberIsValid('aadhaar', '234123412346'), true);
  assert.equal(numberIsValid('aadhaar', '234123412347'), false); // last digit changed
  assert.equal(numberIsValid('aadhaar', '123412341234'), false); // cannot start with 0 or 1
});

test('Driving licence format', () => {
  assert.equal(numberIsValid('license', 'MH1220110012345'), true);
  assert.equal(numberIsValid('license', 'XX1220110012345'), false); // unknown state code
  assert.equal(numberIsValid('license', 'MH1230990012345'), false); // impossible issue year
  assert.equal(numberIsValid('license', 'MH12201100123'), false); // too short
  assert.equal(maskNumber('license', 'MH1220110012345'), 'MH12 ********345');
});

test('document type is detected from its text', () => {
  assert.equal(detectType('INCOME TAX DEPARTMENT GOVT. OF INDIA ABCPS1234F'), 'pan');
  assert.equal(detectType('UNION OF INDIA DRIVING LICENCE TRANSPORT DEPARTMENT'), 'license');
  assert.equal(detectType('GOVERNMENT OF INDIA AADHAAR 2341 2341 2346'), 'aadhaar');
  assert.equal(detectType('GROCERY BILL TOTAL 450'), null);
});

test('numbers are normalized and masked', () => {
  assert.equal(normalizeNumber('2341 2341-2346'), '234123412346');
  assert.equal(maskNumber('aadhaar', '234123412346'), 'XXXX XXXX 2346');
  assert.equal(maskNumber('pan', 'ABCPE1234F'), 'AB******4F');
});

test('entered number is found in OCR text with at most one misread character', () => {
  const pan = 'ABCPE1234F';
  const ocr = (n) => `INCOMETAXDEPARTMENT${n}GOVTOFINDIA`; // OCR text as runChecks flattens it
  assert.equal(textHasNumber(ocr(pan), pan), true);
  assert.equal(textHasNumber(ocr('ABCPE1Z34F'), pan), true); // 2 read as Z
  assert.equal(textHasNumber(ocr('ABCPE134F'), pan), true); // one character missing
  assert.equal(textHasNumber(ocr('ABCPE12O34F'), pan), true); // one extra character
  assert.equal(textHasNumber('XXABCPE1234', pan), true); // last character cut off at the end of the text
  assert.equal(textHasNumber(ocr('ABXPE1Z34F'), pan), false); // two misreads
  assert.equal(textHasNumber(ocr('ABPE134F'), pan), false); // two missing
  assert.equal(textHasNumber(ocr('ZYXWV9876Q'), pan), false);
  // "KL07 2021…": OCR reads the space as O, so the licence appears with one extra character.
  assert.equal(textHasNumber('DLNOKL07O20210012345', 'KL0720210012345'), true);
  // Numbers shorter than 10 characters must match exactly: one wrong digit is too likely by chance.
  assert.equal(textHasNumber('ROLL12345678', '12345678'), true);
  assert.equal(textHasNumber('ROLL12345679', '12345678'), false);
});

test('AES-256-GCM round trip and tamper detection', () => {
  const data = Buffer.from('secret document');
  const enc = encrypt(data);
  assert.deepEqual(decrypt(enc), data);
  enc[enc.length - 1] ^= 1; // flip one bit
  assert.throws(() => decrypt(enc));
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('file type is detected from content, not the name', () => {
  assert.equal(sniffType(Buffer.from('%PDF-1.7 hello world')), 'application/pdf');
  assert.equal(sniffType(Buffer.from('MZ fake.exe renamed.pdf')), null);
});

test('roll number: 2-digit year, MX, 3 digits, year not in the future', async () => {
  const { rollNumber } = await import('../src/lib/util.js');
  assert.equal(rollNumber(' 23mx-347 '), '23MX347');
  assert.throws(() => rollNumber('23MX34'), { status: 400 });
  assert.throws(() => rollNumber('MX23347'), { status: 400 });
  assert.throws(() => rollNumber(undefined), { status: 400 });
  const next = String((new Date().getFullYear() + 1) % 100).padStart(2, '0');
  assert.throws(() => rollNumber(`${next}MX001`), /future/);
  // not a string: a 400 like any other wrong roll number, never a 500 or a match
  for (const v of [{ toString: 1 }, ['23MX347'], 23347, null]) assert.throws(() => rollNumber(v), { status: 400 }, JSON.stringify(v));
});

test('maskEmail keeps the first letter and the domain, at most 6 stars', async () => {
  const { maskEmail } = await import('../src/lib/util.js');
  assert.equal(maskEmail('srinithish.jk@gmail.com'), 's******@gmail.com'); // length of the name is not revealed
  assert.equal(maskEmail('ab@x.in'), 'a*@x.in');
  assert.equal(maskEmail('a@x.in'), 'a@x.in');
});

test('publicUser sends only safe fields: no password, TOTP, PIN or backup-code hashes', async () => {
  const { publicUser } = await import('../src/lib/util.js');
  const user = {
    id: 'u1', name: 'Asha', email: 'asha@example.com', role: 'student', studentId: '23MX347', createdAt: new Date(0),
    passwordHash: 'h', totpSecret: 's', vaultPinHash: 'p', backupCodes: ['c1', 'c2'], tokenVersion: 3,
  };
  const out = publicUser(user);
  assert.deepEqual(Object.keys(out).sort(), ['avatarV', 'backupCodesLeft', 'email', 'hasVaultPin', 'id', 'memberSince', 'name', 'role', 'studentId']);
  assert.equal(out.hasVaultPin, true);
  assert.equal(out.backupCodesLeft, 2);
  assert.deepEqual([publicUser({ id: 'u2' }).hasVaultPin, publicUser({ id: 'u2' }).backupCodesLeft, publicUser({ id: 'u2' }).avatarV], [false, 0, 0]);
});

test('device names, including Chrome, Firefox and Edge on iPhone', async () => {
  const { describeDevice } = await import('../src/lib/security.js');
  const iphone = (app) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${app} Mobile/15E148 Safari/604.1`;
  assert.equal(describeDevice(iphone('CriOS/130.0.6723.90')), 'Chrome on iOS');
  assert.equal(describeDevice(iphone('FxiOS/132.0')), 'Firefox on iOS');
  assert.equal(describeDevice(iphone('EdgiOS/130.0.2849.80')), 'Edge on iOS');
  assert.equal(describeDevice(iphone('Version/18.0')), 'Safari on iOS');
  assert.equal(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'), 'Edge on Windows');
  assert.equal(describeDevice('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 EdgA/130.0.0.0'), 'Edge on Android');
  assert.equal(describeDevice(''), 'Browser on Unknown OS');
});

test('geolocation: private addresses are never sent, public ones go over HTTPS', async () => {
  const { locate } = await import('../src/lib/security.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail('private address was looked up');
  try {
    for (const ip of ['::1', '127.0.0.1', '10.0.0.4', '192.168.1.9', '172.20.0.5', '169.254.1.1', '::ffff:172.20.0.5', '::ffff:10.1.2.3', 'fd12:3456::1', 'fe80::1']) {
      assert.equal(await locate(ip), 'Local network', ip);
    }
    // public addresses go over HTTPS, and a failed or rate-limited lookup is just "Unknown"
    const asked = [];
    const reply = (body) => (url) => { asked.push(url); return Promise.resolve({ json: async () => body }); };
    globalThis.fetch = reply({ success: true, city: 'Chennai', country: 'India' });
    assert.equal(await locate('49.207.1.1'), 'Chennai, India');
    assert.match(asked[0], /^https:\/\/ipwho\.is\/49\.207\.1\.1\?/);
    globalThis.fetch = reply({ success: false, message: 'Rate limit exceeded' });
    assert.equal(await locate('49.207.1.1'), 'Unknown');
    globalThis.fetch = () => Promise.reject(new Error('offline'));
    assert.equal(await locate('49.207.1.1'), 'Unknown');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an OTP passes once, even for two parallel requests with the right code', async () => {
  const { checkOtp } = await import('../src/lib/security.js');
  const { Otp } = await import('../src/models.js');
  const { sha256 } = await import('../src/lib/crypto.js');
  // ponytail: in-memory stand-in for the three Otp queries checkOtp uses; the e2e suite covers real MongoDB.
  let rows = [];
  const tick = () => new Promise((r) => setImmediate(r)); // a DB round trip, so requests interleave
  const matches = (row, q) => row.key === q.key && (!q.codeHash || row.codeHash === q.codeHash)
    && (!q.expiresAt || row.expiresAt > q.expiresAt.$gt);
  const real = { findOneAndDelete: Otp.findOneAndDelete, findOneAndUpdate: Otp.findOneAndUpdate, deleteOne: Otp.deleteOne };
  Object.assign(Otp, {
    findOneAndDelete: async (q) => { await tick(); const row = rows.find((r) => matches(r, q)); rows = rows.filter((r) => r !== row); return row ?? null; },
    findOneAndUpdate: async (q, u) => { await tick(); const row = rows.find((r) => matches(r, q)); if (row) row.attempts += u.$inc.attempts; return row ?? null; },
    deleteOne: async (q) => { await tick(); rows = rows.filter((r) => r._id !== q._id); },
  });
  const issue = (expiresAt = new Date(Date.now() + 60e3)) => { rows = [{ _id: 1, key: 'k', codeHash: sha256('123456'), attempts: 0, expiresAt }]; };
  try {
    issue();
    const both = await Promise.all([checkOtp('k', '123456'), checkOtp('k', ' 123456 ')]);
    assert.deepEqual(both.sort(), [false, true]);
    assert.equal(await checkOtp('k', '123456'), false, 'used code is gone');

    issue();
    for (let i = 0; i < 5; i++) assert.equal(await checkOtp('k', '000000'), false);
    assert.equal(rows.length, 0, '5 wrong guesses delete the code');
    assert.equal(await checkOtp('k', '123456'), false);

    issue(new Date(Date.now() - 1000));
    assert.equal(await checkOtp('k', '123456'), false, 'expired code refused');
    assert.equal(await checkOtp('missing', '123456'), false);

    issue();
    for (const notText of [['123456'], { toString: 1 }, 123456, null]) {
      assert.equal(await checkOtp('k', notText), false, `${JSON.stringify(notText)} is a wrong guess, not a 500`);
    }
    assert.equal(rows[0].attempts, 4, 'and each one counts toward the 5-try limit');
    assert.equal(await checkOtp('k', '123456'), true);
  } finally {
    Object.assign(Otp, real);
  }
});

test('a new OTP email goes out at most once every 30 s per key; the earlier code keeps working', async () => {
  const { sendOtp } = await import('../src/lib/security.js');
  const { Otp } = await import('../src/models.js');
  // ponytail: in-memory stand-in for the three Otp queries sendOtp uses; the e2e suite covers real MongoDB.
  let rows = [];
  const real = { exists: Otp.exists, deleteMany: Otp.deleteMany, create: Otp.create };
  Object.assign(Otp, {
    exists: async (q) => rows.some((r) => r.key === q.key && r.expiresAt > q.expiresAt.$gt),
    deleteMany: async (q) => { rows = rows.filter((r) => r.key !== q.key); },
    create: async (row) => { rows.push({ ...row, expiresAt: new Date(row.expiresAt) }); },
  });
  const mails = () => fs.readdirSync(path.join(process.env.DATA_DIR, 'dev-mail')).filter((n) => n.endsWith('.html')).length;
  const otp = { to: 'gap@demo.test', name: 'Gap' }; // one address per real send: dev-mail file names are ms-stamp + address
  try {
    assert.equal(await sendOtp({ key: 'reset:1', ...otp }), true);
    const first = rows[0].codeHash;
    assert.equal(await sendOtp({ key: 'reset:1', ...otp }), false, 'second request within 30 s sends nothing');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].codeHash, first, 'the code already emailed is kept, so it still works');
    assert.equal(mails(), 1);

    assert.equal(await sendOtp({ key: 'otp:1', ...otp, to: 'gap2@demo.test' }), true, 'another purpose has its own gap');

    rows.find((r) => r.key === 'reset:1').expiresAt = new Date(Date.now() + 4 * 60e3); // sent 60 s ago
    assert.equal(await sendOtp({ key: 'reset:1', ...otp, to: 'gap3@demo.test' }), true, 'after 30 s a new code is sent');
    assert.equal(rows.filter((r) => r.key === 'reset:1').length, 1, 'and it replaces the old one');
    assert.notEqual(rows.find((r) => r.key === 'reset:1').codeHash, first);
    assert.equal(mails(), 3);
  } finally {
    Object.assign(Otp, real);
  }
});

test('a code whose email could not be sent is deleted, so "Resend" right after sends a new one', async () => {
  const { sendOtp } = await import('../src/lib/security.js');
  const { Otp } = await import('../src/models.js');
  let rows = [];
  const real = { exists: Otp.exists, deleteMany: Otp.deleteMany, create: Otp.create, deleteOne: Otp.deleteOne };
  Object.assign(Otp, {
    exists: async (q) => rows.some((r) => r.key === q.key && r.expiresAt > q.expiresAt.$gt),
    deleteMany: async (q) => { rows = rows.filter((r) => r.key !== q.key); },
    deleteOne: async (q) => { rows = rows.filter((r) => !(r.key === q.key && r.codeHash === q.codeHash)); },
    create: async (row) => { rows.push({ ...row, expiresAt: new Date(row.expiresAt) }); },
  });
  // Dev mail goes to DATA_DIR/dev-mail: a plain file in its place makes sending fail, like a refused SMTP send.
  const dir = path.join(process.env.DATA_DIR, 'dev-mail');
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(dir, `${dir}-aside`);
  fs.writeFileSync(dir, '');
  const otp = { key: 'reset:unsent', to: 'unsent@demo.test', name: 'Unsent' };
  try {
    await assert.rejects(sendOtp(otp), 'the failure still reaches the route (a 502 for the user)');
    assert.equal(rows.length, 0, 'the code nobody received is gone');
  } finally {
    fs.rmSync(dir);
    fs.renameSync(`${dir}-aside`, dir);
  }
  try {
    assert.equal(await sendOtp(otp), true, 'a retry within 30 s sends a code');
    assert.equal(rows.length, 1);
  } finally {
    Object.assign(Otp, real);
  }
});

test('request bodies with MongoDB operators are refused, and ids must be plain hex strings', async () => {
  const { hasOperator, rejectOperators, objectId } = await import('../src/lib/util.js');
  assert.equal(hasOperator({ email: 'a@b.in', ids: ['64b7f0c2a1e4d3b2c1a0f9e8'] }), false);
  assert.equal(hasOperator({ docId: { $ne: null } }), true);
  assert.equal(hasOperator({ ids: [{ $gt: '' }] }), true, 'operators inside arrays are found');
  assert.equal(hasOperator(undefined), false);
  let deep = {};
  for (let i = 0; i < 30; i++) deep = { a: deep };
  assert.equal(hasOperator(deep), true, 'very deep bodies are refused');

  let passed;
  rejectOperators({ body: { code: '123456' } }, null, (err) => { passed = err; });
  assert.equal(passed, undefined);
  rejectOperators({ body: { email: { $regex: '.*' } } }, null, (err) => { passed = err; });
  assert.equal(passed.status, 400);

  assert.equal(objectId('64b7f0c2a1e4d3b2c1a0f9e8'), '64b7f0c2a1e4d3b2c1a0f9e8');
  for (const bad of [{ $ne: null }, 12345, 'abc', '64b7f0c2a1e4d3b2c1a0f9eZ', null]) {
    assert.throws(() => objectId(bad), { status: 400 });
  }
});

test('sign-in: no account, wrong password and locked account all fail alike, in similar time', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const { passwordMatches } = await import('../src/routes/auth.js');
  const user = { passwordHash: await bcrypt.hash('right-pass', 12) };
  const timed = async (u, p) => { const t = performance.now(); const ok = await passwordMatches(u, p); return { ok, ms: performance.now() - t }; };

  assert.equal((await timed(user, 'right-pass')).ok, true);
  const wrong = await timed(user, 'wrong-pass');
  const nobody = await timed(null, 'right-pass');
  assert.equal(wrong.ok, false);
  assert.equal(nobody.ok, false);
  assert.ok(nobody.ms > wrong.ms / 3, `unknown email still runs bcrypt (${nobody.ms.toFixed(0)} ms vs ${wrong.ms.toFixed(0)} ms)`);
  assert.equal(await passwordMatches({ ...user, lockedUntil: new Date(Date.now() + 60e3) }, 'right-pass'), false, 'locked');
  assert.equal(await passwordMatches({ ...user, lockedUntil: new Date(Date.now() - 1) }, 'right-pass'), true, 'lock expired');
});

test('breached-password check: only the first 5 SHA-1 characters leave the server, and an outage never blocks', async () => {
  const { isPwned } = await import('../src/lib/security.js');
  const realFetch = globalThis.fetch;
  // SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
  const asked = [];
  const reply = (text) => (url) => { asked.push(url); return Promise.resolve({ text: async () => text }); };
  try {
    globalThis.fetch = reply('0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\n');
    assert.equal(await isPwned('password'), true);
    assert.equal(asked[0], 'https://api.pwnedpasswords.com/range/5BAA6');
    assert.doesNotMatch(asked[0], /1E4C9B93/, 'the rest of the hash is never sent');

    globalThis.fetch = reply('0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n');
    assert.equal(await isPwned('password'), false);
    globalThis.fetch = () => Promise.reject(new Error('offline'));
    assert.equal(await isPwned('password'), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('disposable-email check: only an explicit "disposable: true" blocks, and an outage never blocks sign-up', async () => {
  const { isDisposableEmail } = await import('../src/lib/security.js');
  const realFetch = globalThis.fetch;
  const asked = [];
  const reply = (body) => (url) => { asked.push(url); return Promise.resolve({ json: async () => body }); };
  try {
    globalThis.fetch = reply({ format: true, disposable: true });
    assert.equal(await isDisposableEmail('a+b@mailinator.com'), true);
    assert.equal(asked[0], 'https://www.disify.com/api/email/a%2Bb%40mailinator.com', 'the address is URL-encoded');
    for (const body of [{ disposable: false }, { disposable: 'true' }, {}]) {
      globalThis.fetch = reply(body);
      assert.equal(await isDisposableEmail('rahul@gmail.com'), false, JSON.stringify(body));
    }
    globalThis.fetch = () => Promise.resolve({ json: async () => { throw new SyntaxError('HTML error page'); } });
    assert.equal(await isDisposableEmail('rahul@gmail.com'), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});
