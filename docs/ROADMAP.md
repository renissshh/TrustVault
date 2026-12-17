# TrustVault roadmap

One small change per day. The automation takes the first unchecked task, does it, and ticks it here in the same commit.
Tasks marked **[YOU]** are exercises: the automation commits a write-up in `docs/exercises/`, and SriNithish writes the code.
Full reasoning for each item: the review doc of 25 Nov 2026.

## Phase 1: Real bugs
- [x] Repository cleanup: links to renissshh, remove `client-classic/`, fix stale comments and counts (PR #2)
- [x] One-time faculty view can be opened twice: claim the grant atomically before sending (`routes/documents.js`, `lib/access.js`) + e2e test
- [x] OTP can be used twice: `checkOtp` uses `findOneAndDelete({ key, codeHash })` (`lib/security.js`) + test
- [x] Share link can exceed `maxViews`: atomic `$inc` with a `views < maxViews` condition (`routes/public.js`) + test
- [~] **[YOU]** TOTP replay and backup-code reuse: make `checkSecondFactor` atomic (`routes/auth.js`) – exercise written – waiting for SriNithish ([docs/exercises/01-totp-replay-backup-code-reuse.md](exercises/01-totp-replay-backup-code-reuse.md))
- [x] Documents stuck in "running" after a restart: re-run stale checks from `jobs.js` + test

## Phase 2: Security hardening
- [x] Block NoSQL operator injection + type-check `docId` / `ids` request fields (`lib/util.js`, `index.js`, `shares.js`, `documents.js`) + test
  - Note: done as one middleware that refuses any JSON body key starting with `$`, instead of `mongoose.set('sanitizeFilter', true)`. sanitizeFilter would also rewrite the 30+ operators the code uses on purpose (`$in`, `$lt`, `$ne`…) unless each is wrapped in `mongoose.trusted()`, and a forgotten wrap silently matches nothing.
- [x] Login user enumeration: dummy bcrypt compare, one message for every failure (`routes/auth.js`) + test
- [x] Admin role change requires step-up and revokes the target's sessions (`routes/admin.js`, `pages/Admin.jsx`) + test
- [~] **[YOU]** Lockout DoS: lock per IP + account instead of per account only – exercise written – waiting for SriNithish ([docs/exercises/02-lockout-dos.md](exercises/02-lockout-dos.md))
- [x] Geolocation over HTTPS (ipwho.is), and say so in the privacy policy (`lib/security.js`, `pages/Privacy.jsx`) + test
- [x] Remove `Export` records and files on account deletion (`jobs.js` `removeExports`, `routes/auth.js`) + test

## Phase 3: Engineering quality
- [x] ESLint (flat config) for server and client, run in CI (`eslint.config.js`, `ci.yml`)
- [ ] Prettier config + format the codebase in one commit
  - Note (29 Nov): postponed on purpose. Reformatting every file now would rewrite `routes/auth.js`, which exercises 01 and 02 ask SriNithish to change, so his work would start with merge conflicts. Do it right after both exercises are merged, in one commit listed in `.git-blame-ignore-revs` so `git blame` skips it. Moved on to the next task.
- [x] Structured logging with pino instead of `console.*` (`lib/log.js`, `sendMailInBackground` in `lib/mail.js`)
- [x] `/api/health` endpoint (DB ping), used by Render's health check (`routes/health.js`, `render.yaml`) + test
- [x] Unit tests for `ledger.js` (chain break, edited block) (`test/ledger.test.js`)
- [~] **[YOU]** Unit tests for `lib/access.js` grant rules – exercise written – waiting for SriNithish ([docs/exercises/03-access-grant-tests.md](exercises/03-access-grant-tests.md))

## Phase 4: AWS (cloud-engineer track)
- [x] Storage adapter interface in `lib/crypto.js` (disk / GridFS; S3 is the next task), no behaviour change + test
- [x] S3 storage backend (SSE-KMS), behind `FILE_STORE=s3` (`lib/crypto.js` `s3Store`, `config.js`, DEPLOY.md) + test with a fake S3 client
  - Remaining step for SriNithish (needs an AWS account): create the bucket, KMS key and IAM policy from DEPLOY.md "Optional: files in Amazon S3", run locally with `FILE_STORE=s3`, upload one document and confirm it shows "AWS-KMS" encryption in the S3 console.
- [x] Envelope encryption: a data key per document, wrapped by an AWS KMS key; keep the old VAULT_KEY path for existing files (`lib/crypto.js` `seal`/`unseal`) + tests with a fake KMS client
  - Remaining step for SriNithish (needs an AWS account): set `KMS_KEY_ID` to a real key, upload a document, open it again, and find the `GenerateDataKey` and `Decrypt` events in CloudTrail.
- [~] **[YOU]** Key-rotation script: re-wrap data keys with a new KMS key – exercise written – waiting for SriNithish ([docs/exercises/04-key-rotation-script.md](exercises/04-key-rotation-script.md))
- [x] OCR checks via a queue (SQS) and a separate worker process (`lib/queue.js`, `worker.js`, `jobs.js` `handleCheckJob`) + tests with a fake SQS client
  - Remaining step for SriNithish (needs an AWS account): create the queue and dead-letter queue from DEPLOY.md "Optional: checks in a worker (SQS)", run the API and `npm run worker` with `QUEUE=sqs` and `FILE_STORE=s3`, and watch one upload go from "Checking..." to a result.
- [x] Ledger anchoring: daily head hash written to S3 with Object Lock, checked by the integrity check (`lib/anchor.js`, `lib/ledger.js`) + tests with a fake S3 client
  - Remaining step for SriNithish (needs an AWS account): create the Object Lock bucket from DEPLOY.md "Optional: ledger anchors in S3" with `ANCHOR_RETAIN_DAYS=1`, start the server, and confirm the `ledger/<date>.json` object shows "Compliance" retention. Then edit a block in MongoDB, recompute the chain, and watch the integrity check report the anchor.
- [x] Infrastructure as code for the AWS resources (CDK in `infra/`) + a deploy doc (DEPLOY.md "All AWS resources at once") + template tests
  - Remaining step for SriNithish (needs an AWS account): `npx cdk bootstrap` and `npx cdk deploy -c anchorRetainDays=1` in `infra/`, then follow the env list in DEPLOY.md.

## Phase 5: UI refresh
- [x] Audit pages for accessibility (labels, focus, contrast) and fix the worst issues (axe-core on 15 pages, both themes)
  - Left on purpose: the landing page's "lights up word by word" sentence shows unlit words in faint grey. They are hidden from screen readers and the full sentence is in a screen-reader-only span, but axe still reports their contrast.
- [x] Split the large pages (`Documents.jsx`, `Security.jsx`, `Login.jsx`) into components (`document-modals.jsx`, `security-flows.jsx`, `auth-shell.jsx`)
- [x] Code-split the landing page's three.js bundle (build warns about chunk size) (`vite.config.js`)
  - Note: the 3D model was already loaded lazily. three.js now has its own cached chunk, and the warning limit sits above the two on-demand chunks (three, heic2any).
- [ ] Refresh screenshots in `docs/screenshots` after the changes
  - Blocked (30 Nov): the app screenshots need the seeded demo data (`npm run demo`), which needs MongoDB, and the nightly environment cannot run or download it. Screenshots from a mocked API would show made-up data, so none were taken. On your laptop: `npm run demo`, then retake the pages whose look changed this week: any page with the account avatar (now cyan, not violet), Admin → Users (role change opens the security check), and the light-theme landing chip.

## Extras (small items found along the way)
- [x] Browser test "sign-in reaches the dashboard" failed now and then: it measured the hold button before the step's slide-in moved it (`tests/ui/run.mjs`)
- [x] Security patch updates from `npm audit fix` (lockfiles only): mongoose 8.24.11, multer 2.5.0, body-parser 2.4.0, nodemailer 10.6.2, qs 6.17.1; shell-quote under `concurrently` (dev only)
  - Left on purpose: glob/minimatch advisories inside `archiver` 7. The fix is archiver 8 (breaking), and TrustVault only calls `archive.append(buffer)`, never the glob/directory helpers those advisories are about. Upgrade together with `archiver-zip-encrypted` when it supports archiver 8.
- [x] Unit tests for the OCR number match (`textHasNumber` in `lib/verify.js`): one misread, extra or missing character passes, two do not
- [x] Unit tests for the PDF originality checks (editor in metadata, edited after creation, signed) using PDFs built with pdf-lib (`test/verify.test.js`)
  - Found a real gap while writing them: a Producer written as a hex UTF-16 string (`/Producer <FEFF…>`, what pdf-lib and many other tools write) was never read, so an editor named that way passed the "No editing software" check. `lib/verify.js` now reads both forms.
- [x] Unit tests for the export size tools (`compressTo`, `compress`, `mergeSides` in `lib/files.js`) (`test/files.test.js`)
  - Found a real bug while writing them: a photo smaller than 320 px that was over the size limit skipped the resize loop entirely, so the original PNG came back unchanged, named `.jpg` and marked "too big". The loop now runs at least once.
- [x] Unit tests for the leak-tracing watermark (`watermark` in `lib/files.js`): photo keeps its size and is marked, a label with `&` and `<` cannot break the SVG overlay, a PDF keeps every page (`test/files.test.js`)
- [x] Unit tests for `maskEmail` and `publicUser` (`lib/util.js`): the user object sent to the browser has an exact field list, so a new secret field on the model cannot leak by accident (`test/core.test.js`)
- [x] Unit tests for the vault PIN lock and the route guards (`checkPin`, `requireVault`, `requireStepUp`, `requireRole` in `middleware/auth.js`) (`test/auth-guards.test.js`)
- [x] Vault PIN: parallel wrong guesses each count toward the 5-try lock (atomic `$inc` in `checkPin`, `middleware/auth.js`) + test
  - Found while writing the guard tests: every request holds its own copy of the user, so `pinFails += 1; save()` let a burst of parallel wrong PINs count as one try. Same family as exercise 01 (TOTP replay).
- [x] Unit tests for the breached-password and disposable-email checks (`isPwned`, `isDisposableEmail` in `lib/security.js`): only 5 hash characters are sent, and an outage never blocks sign-up (`test/core.test.js`)
- [x] Document types from requests must be real type names: `isDocType` (own key of `TYPE_LABELS`, string only) in upload, re-type and faculty requests (`routes/documents.js`, `routes/records.js`) + test (`test/records.test.js`)
  - Found while reading the request flow: `TYPE_LABELS[t]` is also truthy for inherited names like `constructor`, and an array `['pan']` reads as `"pan"`. `AccessRequest.types` has no enum, so a request for `constructor` was stored and the student's email listed "function Object() { [native code] }".
- [x] Text fields in request bodies must be strings: `text()` in `lib/util.js`, used for sign-up name/email/password, password reset and change, vault PIN, share recipient and upload title + test (`test/input.test.js`)
  - Found while checking item above: a regex `.test()` turns `["123456"]` into `"123456"`, so arrays passed validation and then crashed in `.trim()` or bcrypt with a 500. Login and the PIN check already used `String()`, so they were fine.
- [x] Security patch updates from `npm audit fix` (lockfiles only): react-router 7.18.7 (+ set-cookie-parser 2.7.3) in the client, cross-spawn 7.1.2 in the server
  - react-router's two advisories are about server-side rendering and its turbo-stream decoder; TrustVault renders in the browser only, so this is hygiene, not an active hole. The glob/minimatch advisories under `archiver` stay as noted above.
- [x] One code email per 30 seconds: `sendOtp` sends nothing when a code for the same purpose went out less than 30 s ago, and that code keeps working (`lib/security.js`) + test (`test/core.test.js`, e2e)
  - Found while reading the share-link flow: the server had no resend gap (only the sign-in page's button waited 30 s), so anyone who knew an email address could send it one email per request from "Forgot password" or a share link's "Send code", up to the IP rate limit. The gap is silent, not an error, so "Forgot password" still answers the same for every address.
- [x] Revoking a share link or a signed-in device: 404 for an id that is not yours, and the audit entry names what was revoked, written once (`routes/shares.js`, `routes/auth.js`) + test (`test/shares.test.js`)
  - Found while reading the share flow: both routes always answered "ok" and always wrote a bare `share.revoke` / `session.revoke` entry, even for someone else's id or a link that was already revoked, so the activity log could list revocations that never happened and never said which link or device.
- [x] One-time export download link: read the ZIP first, then use up the link (still atomic), and delete the file after sending (`routes/public.js`) + test (`test/shares.test.js`)
  - Found while checking the export clean-up: the link was deleted before the ZIP was read, so one storage error (S3 or GridFS hiccup) burned the link and left the ZIP with no record, which the clean-up job could then never find.
- [x] Answering a document request (approve / deny / revoke) is one atomic update on the expected status, so two answers sent at once cannot both win (`routes/access.js`) + test (`test/access.test.js`)
  - Found while reading the consent flow: the route read the request, checked `status`, then `save()`d its own copy, so "Approve" in one tab and "Deny" in another both answered "ok", both were audited, and the faculty member got two emails that contradict each other. Same family as exercise 01 and the vault PIN fix.
- [x] Upload expiry date: `expiryDay` accepts only "" or a real YYYY-MM-DD day and is checked before the file is stored (`routes/documents.js`) + test (`test/documents.test.js`)
  - Found while reading the upload flow: `expiryDate` went straight to `Document.create`, so a value that is not a date ("soon", a repeated field) was a Mongoose error, a 500, and `storeFile` had already written the encrypted file, which then had no record and was never cleaned up. "2026-02-31" was quietly stored as 3 March.
- [x] Inviting an admin needs the same fresh security check (step-up) as changing someone's role to admin; the Invitations tab runs the security check first (`routes/admin.js`, `pages/Admin.jsx`) + test (`test/admin.test.js`)
  - Found while reading the admin routes: the role change was protected, but `POST /admin/invites` with `role: 'admin'` only had a confirm dialog, so a stolen admin session could invite an address it controls and get a second admin account without ever passing the check. Faculty invitations are unchanged.
- [x] One pending document request per faculty member and student, enforced by a partial unique index, so a double click stores, audits and emails one request; a batch request skips only the duplicates (`models.js`, `routes/records.js`) + test (`test/records.test.js`)
  - Found while reading the faculty request flow: `exists()` then `create()` let two clicks both pass the check, so the student got two identical requests and two emails. Same family as the approve/deny fix above. If an existing database already holds two pending requests for the same pair, MongoDB cannot build the index (the server still starts and logs it): deny or approve one of them, then restart.
- [x] Resetting someone's 2FA needs the admin's fresh security check (step-up), like a role change or an admin invitation; the three admin flows share one last-step component (`routes/admin.js`, `pages/Admin.jsx`) + test (`test/admin.test.js`, e2e)
  - Found while reading the admin routes after the invitation fix: "Reset 2FA" only had a confirm dialog, so a stolen admin session plus a leaked password (credential stuffing) was enough to strip any user's second factor and sign in as them.
- [x] Names are 2 to 100 characters at sign-up and on the profile (`personName` in `lib/util.js`), and the last text fields read with `String()` use `text()`: forgot-password and invitation email, roll number on the profile, faculty request reason (`routes/auth.js`, `routes/admin.js`, `routes/records.js`, `Login.jsx`, `Security.jsx`) + test (`test/input.test.js`)
  - Found while reading the request flows above: a name had no upper limit (the 200 KB body limit was the only cap) and goes into every email, audit entry and faculty list; sign-up accepted a 1-letter name that the profile page then refused; and `String()` stored an object as "[object Object]" (a request reason emailed to a student) or threw a 500 for `{ "toString": "x" }`.
- [x] Background jobs: one expiry reminder that cannot be sent no longer stops the other reminders, and a failing step no longer skips the export ZIP cleanup or the daily ledger anchor (`run` in `jobs.js`) + test (`test/jobs.test.js`)
  - Found while reading the jobs after the export fixes: the 6-hourly job was one `await` chain, so a single refused address (Brevo answers 400) or a document whose owner is gone threw out of the reminder loop, and every later reminder, the expired-ZIP cleanup and the anchor were skipped on that run and on every run after it, since the same reminder failed again each time.
- [x] Changing a document's type waits until its check has finished: the route claims the document atomically (`autoCheck.state` not "running") and answers 409 otherwise; the "Change type" button is hidden while the check runs (`routes/documents.js`, `pages/Documents.jsx`) + test (`test/documents.test.js`)
  - Found while reading the jobs fix above: the button showed while "Checking now", so a re-type started a second check next to the first. Whichever finished last won, so the older check, written for the old type, could overwrite the new result or add a "rejected" ledger block for a type the document no longer had; two quick re-types also ran OCR twice. Same family as the approve/deny and one-time-view fixes.
- [x] Email codes must be strings: `checkOtp` reads the code with `text()`, so anything else is a wrong guess that counts toward the 5-try limit (`lib/security.js`) + test (`test/core.test.js`)
  - Found while checking which `String()` reads were left after the name fix: `checkOtp` serves sign-up, sign-in, password reset, the security check and the share link (no sign-in needed). `String()` threw a 500 for `{ "code": { "toString": 1 } }` and read `["123456"]` as the code. `routes/auth.js` still has a few `String()` reads (sign-in, TOTP); they are left until exercises 01 and 02 are merged, since both change that file.
- [x] Roll numbers and batch codes must be strings: `rollNumber` (`lib/util.js`, sign-up and profile) and `batchOf` (`routes/records.js`, faculty batch request and filter) read with `text()` + test (`test/core.test.js`, `test/records.test.js`)
  - Found while checking the `String()` reads left outside `routes/auth.js`: sign-up with `{ "studentId": { "toString": 1 } }` or a batch request with `{ "group": { "toString": 1 } }` threw a 500, and `["23MX347"]` passed as a roll number. Only `routes/auth.js` still has `String()` reads now (sign-in, TOTP), left until exercises 01 and 02 are merged.
- [x] A share link whose email could not be sent is deleted again, so the owner's list never shows an "active" link nobody received (`routes/shares.js`) + test with a refusing email provider (`test/shares.test.js`)
  - Found while reading the share flow: the link was stored before the email went out, and the token exists only in that email. When sending failed (wrong Brevo key, refused address) the owner got the 502 but the Shares page still listed the link as active, and a retry added a second one.
- [x] An invitation whose email could not be sent is deleted again, and the older link for that address is revoked only after the new one was sent (`routes/admin.js`) + test (`test/admin.test.js`)
  - Found after the share-link fix above, same flow: the old invitation was revoked first, the new one stored and audited, then the email failed. The admin got a 502, the list showed a "pending" invitation nobody received, and the link the person may already have had stopped working.
- [x] A document deleted while its check runs gets no "verified" / "rejected" ledger block afterwards: the block is added only when the result was saved to a document that still exists (`checkInBackground` in `routes/documents.js`) + test (`test/documents.test.js`)
  - Found while reading the delete flow: the check (OCR, a few seconds) keeps running after the reply, and deleting the document meanwhile wrote the "delete" block first, then the check's `updateOne` matched nothing but still appended a "verified" or "rejected" block. The ledger then said a document was verified after it was deleted. The queue worker uses the same function, so it is fixed there too.
- [x] An email code whose email could not be sent is deleted again, so "Resend" right after sends a new code instead of nothing (`sendOtp` in `lib/security.js`) + test (`test/core.test.js`)
  - Found after the share-link and invitation fixes, same pattern: the code was stored before the email went out. When sending failed (SMTP or Brevo outage, refused address) the user saw the error, and for the next 30 seconds the resend gap treated the code nobody received as "already sent", so "Resend" quietly sent nothing. This serves sign-up, sign-in, password reset, the security check and share links.
- [x] Deleting a document: the record is claimed and deleted in one query before the file, so two deletes at once write one "delete" block and audit entry, and a database error can no longer leave a record whose file is gone (`routes/documents.js`) + test (`test/documents.test.js`)
  - Found while fixing the deleted-during-check item above: the route removed the encrypted file first and the record after. Deleting from two tabs wrote two "delete" blocks and two audit entries (removing a missing file is not an error), and a database hiccup between the two steps left a document with no file, which the integrity check then reports as tampered. A failed file removal is now logged with the file name instead.
