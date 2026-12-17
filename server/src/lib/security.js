import crypto from 'node:crypto';
import { Otp } from '../models.js';
import { sendMail } from './mail.js';
import { sha256, randomCode } from './crypto.js';
import { esc, text } from './util.js';

// Loopback, private, link-local (IPv4 and IPv6) and unique-local IPv6; IPv4-mapped addresses are unwrapped first.
const PRIVATE_IP = /^(::1$|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|f[cd]|fe[89ab])/i;

// Approximate city for sign-in records, from ipwho.is (free, no key, HTTPS: the address is not sent in plain text).
// Only the IP address is sent; the privacy policy says so.
// ponytail: the free tier allows 1,000 lookups a day per server IP; for more, use a local GeoLite2 database.
export async function locate(ip = '') {
  if (PRIVATE_IP.test(ip.replace(/^::ffff:/i, ''))) return 'Local network';
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,city,country`, { signal: AbortSignal.timeout(2500) });
    const j = await res.json();
    return j.success === true && j.city ? `${j.city}, ${j.country}` : 'Unknown';
  } catch {
    return 'Unknown';
  }
}

// Mobile Chrome, Firefox and Edge use their own tokens (CriOS, FxiOS, EdgiOS, EdgA) and also say "Safari".
export function describeDevice(ua = '') {
  const browser = /edg(a|ios)?\//i.test(ua) ? 'Edge' : /(chrome|crios)\//i.test(ua) ? 'Chrome' : /(firefox|fxios)\//i.test(ua) ? 'Firefox' : /safari\//i.test(ua) ? 'Safari' : 'Browser';
  const os = /windows/i.test(ua) ? 'Windows' : /android/i.test(ua) ? 'Android' : /iphone|ipad/i.test(ua) ? 'iOS' : /mac os/i.test(ua) ? 'macOS' : /linux/i.test(ua) ? 'Linux' : 'Unknown OS';
  return `${browser} on ${os}`;
}

// Have I Been Pwned (public-apis list). k-anonymity: only the first 5 chars of the SHA-1 leave the server.
export async function isPwned(password) {
  const hash = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, { signal: AbortSignal.timeout(3000) });
    return (await res.text()).split('\n').some((line) => line.startsWith(hash.slice(5)));
  } catch {
    return false;
  }
}

// Disify (public-apis list): rejects throw-away inboxes like mailinator so OTPs reach a real person.
export async function isDisposableEmail(email) {
  try {
    const res = await fetch(`https://www.disify.com/api/email/${encodeURIComponent(email)}`, { signal: AbortSignal.timeout(3000) });
    return (await res.json()).disposable === true;
  } catch {
    return false; // API down: don't block sign-ups
  }
}

const OTP_LIFE = 5 * 60e3;
const RESEND_GAP = 30e3; // the sign-in page's "Resend code" button also waits 30 s

// Returns false, sending nothing, when a code for this key went out less than 30 s ago: that code still works.
// Without the gap, anyone who knows an email address could flood it from "Forgot password" (one email per request).
// It is silent, not a 429, so "Forgot password" still answers the same for every address.
// ponytail: check-then-create, so a burst of parallel requests can still send a few; the IP rate limit caps that.
export async function sendOtp({ key, to, name }) {
  if (await Otp.exists({ key, expiresAt: { $gt: new Date(Date.now() + OTP_LIFE - RESEND_GAP) } })) return false;
  const code = randomCode();
  const codeHash = sha256(code);
  await Otp.deleteMany({ key });
  await Otp.create({ key, codeHash, expiresAt: Date.now() + OTP_LIFE });
  await sendMail({
    to,
    subject: `${code} is your TrustVault code`,
    title: 'Your one-time code',
    body: `<p>Hi ${esc(name)},</p><p>Your code is:</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:8px 0">${code}</p>
      <p>It expires in 5 minutes. Never share it with anyone, including TrustVault staff.</p>`,
  }).catch(async (err) => {
    // This code reached nobody: delete it, or the 30 s gap above would make the next "Resend" send nothing for 30 s.
    await Otp.deleteOne({ key, codeHash });
    throw err;
  });
  return true;
}

// Atomic: the code is deleted in the same query that matches it, so two parallel requests
// with the right code cannot both pass (findOne + deleteOne left a gap between read and delete).
// The code must be a string: anything else counts as a wrong guess. String() read ["123456"] as the code and threw a
// 500 for { "toString": 1 }, and the share link's code check needs no sign-in.
export async function checkOtp(key, code) {
  const codeHash = sha256(text(code).trim());
  if (await Otp.findOneAndDelete({ key, codeHash, expiresAt: { $gt: new Date() } })) return true;
  const otp = await Otp.findOneAndUpdate({ key }, { $inc: { attempts: 1 } }, { new: true });
  if (otp && otp.attempts >= 5) await Otp.deleteOne({ _id: otp._id }); // 5 wrong guesses kills the code
  return false;
}
