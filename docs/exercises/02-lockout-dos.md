# Exercise 02: account lockout can be used to lock anyone out

**Roadmap task:** Phase 2, "Lockout DoS: lock per IP + account instead of per account only".
**You write the code.** This page explains the bug, how to see it, and how to check your fix.

## The bug

`POST /api/auth/login` (`server/src/routes/auth.js`) counts wrong passwords **on the user document**:
`user.failedLogins += 1`, and at 5 it sets `user.lockedUntil = now + 15 min`. While `lockedUntil` is in the future,
`passwordMatches()` returns `false` even for the right password.

The counter belongs to the *account*, not to the person typing. So anyone who knows a student's email can type 5 wrong
passwords and lock that student out for 15 minutes, then do it again every 15 minutes, from any computer. Emails are
easy to guess here (college format) and are shown to faculty. During placement week, that is a real denial of service:
"I could not upload my marksheet in time."

The existing `express-rate-limit` at the top of `auth.js` (60 POSTs per 15 min per IP) does not help: the attacker
needs only 5 requests per 15 minutes.

## Reproduce

1. Start the server and create a student account (or use `npm run demo`).
2. From a terminal (this is "the attacker", a different browser or IP does not matter):
   ```sh
   for i in 1 2 3 4 5; do
     curl -s -X POST localhost:5000/api/auth/login -H 'content-type: application/json' \
       -d '{"email":"<student email>","password":"wrong"}'; echo
   done
   ```
3. Now sign in as that student in the browser with the **right** password. Today: refused for 15 minutes, and the
   student gets an "account locked" email. After your fix: the student signs in normally, and the attacker's IP is the
   one that has to wait.

## Files involved

- `server/src/routes/auth.js` – the `/login` route and `passwordMatches()` (added this week, read its comment)
- `server/src/models.js` – `User.failedLogins`, `User.lockedUntil`; a new small model if you choose that approach
- `server/src/middleware/auth.js` – `startSession` resets `failedLogins` / `lockedUntil` after a successful sign-in
- `server/src/routes/admin.js` – the admin "Unlock" button and the `locked` flag in the users list
- `server/test/core.test.js` – where the unit test goes

## Fix approach (in words – no code here on purpose)

Count failures per **(IP address, email)** pair instead of per account:

- A failure from IP A for `rahul@…` adds to the counter `A|rahul@…` only. After 5, *that pair* waits 15 minutes.
- The real Rahul, from his own IP, has his own counter at 0 and signs in normally.
- An attacker guessing Rahul's password from one IP is still slowed down exactly as before.

Two reasonable ways to store the counters (pick one and be ready to say why):

1. **A small Mongoose model** (e.g. `LoginFail { key, count, expiresAt }`) with a TTL index on `expiresAt`, updated with
   one atomic `findOneAndUpdate(..., { $inc: { count: 1 } }, { upsert: true })`. Works with several server instances.
   The `Otp` model already uses a TTL index – copy that pattern.
2. **`express-rate-limit`** (already installed) as a second limiter on `/login` only, with a `keyGenerator` that returns
   IP + lower-cased email, and `skipSuccessfulRequests: true` so only failures count. Very little code, but the default
   store is in memory: counters reset on restart and are not shared between instances. Mark that with a
   `ponytail:` comment if you choose it.

Then decide what to do with the old account-wide lock:

- Remove the `lockedUntil` check from `passwordMatches()` (or keep it only for an admin's manual lock, if you want one).
- **Distributed guessing** (many IPs, one account) is the reason account locks exist. Keep a much higher
  account-wide limit (for example 50 failures per hour from all IPs) that slows sign-in down instead of blocking it,
  or that only emails the owner. Say in the code comment which one you chose.
- Keep the "your account had many wrong passwords" email, but send it at most once per window, not on every attempt.
- Do not undo this week's enumeration fix: a limited IP must get the **same** 401 message as a wrong password
  (or the generic 429 that every rate limit returns, for every email, existing or not).

## Hints

- `req.ip` is the client IP because `app.set('trust proxy', ...)` is configured in `index.js`; check `config.js` to see
  what it is set to on Render.
- IPv6 users often control a whole /64 range. Look at how `express-rate-limit` recommends keying IPv6 addresses in the
  version you have installed (its docs and changelog) before you use the raw `req.ip`.
- `startSession` resets `failedLogins` – decide what a successful sign-in should reset in your design
  (only that pair's counter).
- The admin "Unlock" button calls `POST /admin/users/:id/unlock`. If accounts can no longer be locked by others,
  what should that button do now? Changing or removing it is part of the task.

## Verify

1. **Unit test** in `server/test/core.test.js`. Stub the model (or call the limiter's logic) with an in-memory store,
   like the test "an OTP passes once, even for two parallel requests with the right code":
   - 5 failures from IP A for an email → IP A is refused for that email, even with the right password
   - the right password from IP B for the same email → succeeds
   - 5 failures from IP A for email X do not limit IP A for email Y
   - unknown email and real email get the same response once limited (no enumeration)
2. `npm test --prefix server` passes.
3. If you can run MongoDB locally: `npm run test:e2e --prefix server` still passes.
4. Repeat the curl check above.
5. Tick the task in `docs/ROADMAP.md` in the same commit.

## Questions to be ready for (viva / interview)

- Why does a per-account lock help an attacker, and what attack does it still stop that a per-IP limit alone does not?
- What happens to your counters when Render runs two instances, or restarts the server?
- A whole college shares one public IP behind NAT. What does that mean for an (IP, email) key versus an IP-only key?
