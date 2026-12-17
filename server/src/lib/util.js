import { Audit } from '../models.js';

export const httpError = (status, message, code) => Object.assign(new Error(message), { status, ...(code && { code }) });

// A text field from a request body: the string itself, or '' for anything else. A regex check alone is not enough:
// .test() turns an array like ["Passw0rd1"] into a string and passes it, then .trim() or bcrypt throws (a 500).
export const text = (value) => (typeof value === 'string' ? value : '');

// A person's name, trimmed: 2-100 characters. It goes into emails, audit entries and faculty lists, so the 200 KB
// body limit is not a sensible cap.
export function personName(value) {
  const name = text(value).trim();
  if (name.length < 2 || name.length > 100) throw httpError(400, 'Enter your full name (2 to 100 characters).');
  return name;
}

export const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const maskEmail = (email) =>
  email.replace(/^(.)(.*)(@.*)$/, (_, first, rest, domain) => first + '*'.repeat(Math.min(rest.length, 6)) + domain);

export const audit = (req, action, detail = '', subject = req.user?._id) =>
  Audit.create({ user: req.user?._id, subject, action, detail, ip: req.ip });

// A JSON key that starts with "$" is a MongoDB operator ({ "docId": { "$ne": null } } would match any document),
// never a real field, so such a body is refused before any route can put it in a query. Bodies nested deeper than
// 20 levels are refused too: no real form needs that, and it keeps the check cheap.
export function hasOperator(value, depth = 0) {
  if (!value || typeof value !== 'object') return false;
  if (depth > 20) return true;
  return Object.entries(value).some(([k, v]) => k.startsWith('$') || hasOperator(v, depth + 1));
}

export function rejectOperators(req, res, next) {
  next(hasOperator(req.body) ? httpError(400, 'The request contains a field name that is not allowed.') : undefined);
}

// A document id sent in a request body: exactly a 24-character hex string, not an object or a number.
export function objectId(value) {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw httpError(400, 'Invalid document id.');
  return value;
}

// MCA roll numbers: 2-digit joining year + "MX" + 3-digit number, e.g. 23MX347 (joined 2023, number 347).
// Only these students may sign up; the year cannot be in the future. Returns the cleaned number or throws a 400.
// Read with text(): String() threw a 500 for { "toString": 1 } and read ["23MX347"] as a roll number.
export function rollNumber(value) {
  const roll = text(value).toUpperCase().replace(/[\s-]/g, '');
  const m = /^(\d{2})MX(\d{3})$/.exec(roll);
  if (!m) throw httpError(400, 'Enter your MCA roll number, like 23MX347: the 2-digit year you joined, MX, then your 3-digit number.');
  if (+m[1] > new Date().getFullYear() % 100) throw httpError(400, `The year in ${roll} is in the future. Check your roll number.`);
  return roll;
}

export const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  studentId: u.studentId,
  avatarV: u.avatarV || 0,
  memberSince: u.createdAt,
  hasVaultPin: Boolean(u.vaultPinHash),
  backupCodesLeft: u.backupCodes?.length ?? 0,
});
