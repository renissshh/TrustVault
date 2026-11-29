# Exercise 03: unit tests for the consent rules in `lib/access.js`

**Roadmap task:** Phase 3, "Unit tests for `lib/access.js` grant rules".
**You write the tests.** This page lists what the rules are, which cases matter, and how to test them without MongoDB.

## Why this matters

`server/src/lib/access.js` is the consent model: the reason a faculty member can see a student's PAN card at all.
It is about 40 lines, and every line is a rule an interviewer can ask about. Today only the e2e suite
(`server/e2e/run.mjs`, needs MongoDB) checks it. A unit test makes every rule visible, runs in a second with
`npm test`, and protects the rules when you refactor (for example in exercise 01's style of atomic updates).

## The rules (read the file and check each one yourself)

`assertDocAccess(viewer, doc)` – called before a staff member opens someone else's document:

1. Only the role `verifier` (shown as "Faculty") may open another person's document. Admins may **not**.
2. Faculty need an **approved**, **unexpired** request (`activeGrants`) from **this** faculty member to **this** student.
3. The request must cover the document's **type** (`granted` includes `doc.type`).
4. Each document opens **once** per request: a document already in `opened` does not count.
5. If no grant is left but the document was opened before, the error says "You already opened this document once";
   otherwise it says "The student has not given you access".
6. With several grants, the newest one that still allows the document is returned (`sort({ createdAt: -1 })`).

`useGrant(grant, doc)` – called just before the file is sent:

7. The claim is one atomic `findOneAndUpdate` whose filter requires `status: 'approved'`, not expired, and the document
   **not** yet in `opened`. No match → 403. (This week's commit 35c5052 made this atomic; read its message.)
8. When every document of the granted types has been opened, the request becomes `used`.

## Files involved

- `server/src/lib/access.js` – the code under test (do not change its behaviour)
- `server/src/models.js` – `AccessRequest` fields: `verifier`, `student`, `granted`, `opened`, `status`, `expiresAt`
- `server/src/routes/documents.js` around line 130 – how the route calls the two functions
- new file `server/test/access.test.js`

## How to test without MongoDB

Copy the pattern of `server/test/ledger.test.js` (added this week): replace the model methods the code calls with
small in-memory functions, and restore them in `finally` if other tests in the file need the real ones.

- `AccessRequest.find(query)` must return something with `.sort()`, because `activeGrants` chains it.
- `AccessRequest.exists`, `AccessRequest.findOneAndUpdate`, `AccessRequest.updateOne`, `Document.countDocuments`.
- Your stub of `findOneAndUpdate` must honour the filter (`status`, `expiresAt.$gt`, `opened.$ne`), or test 7 proves
  nothing. Keep the stub small: only the operators `access.js` really uses.
- `opened` holds ObjectIds and the code calls `id.equals(doc._id)`. Use real ids:
  `new mongoose.Types.ObjectId()` (import `mongoose`), not strings.
- Errors are `httpError`s: check them with `assert.rejects(promise, { status: 403, message: /already opened/ })`.

## Cases to write (at least)

- an admin, and a student, are refused (rule 1)
- faculty with no request → "has not given you access"
- a pending, denied or expired request → refused (rule 2)
- an approved request for `pan` does not open an `aadhaar` document (rule 3)
- an approved request opens the document; after `useGrant`, opening it again → "already opened" (rules 4, 5, 7)
- two parallel `useGrant` calls for the same document → exactly one succeeds (add a `setImmediate` tick in the stub,
  like the OTP test in `core.test.js`)
- after the last granted document is opened, the request's status is `used`; with one left, it stays `approved` (rule 8)
- another faculty member's approved request does not let this one in

## Hints

- Start with one passing test for the simplest refusal (rule 1). It needs no stubs at all. Why?
- Write the expected error text as a regex on the key words, so a wording change does not break every test.
- While reading, you will find a stale comment in `access.js` (what does `assertDocAccess` really return?). Fix the
  comment in the same commit and say so in the commit message.

## Verify

1. `npm test --prefix server` passes, and the new tests fail if you break a rule on purpose (try deleting
   `opened: { $ne: doc._id }` from the filter, run the tests, then put it back). A test that cannot fail tests nothing.
2. `npm run lint` passes.
3. Tick the task in `docs/ROADMAP.md` in the same commit.

## Questions to be ready for (viva / interview)

- Why is the "already opened" check done twice: once in `grantFor` (JavaScript) and again in the `useGrant` filter?
- Why may an administrator, the most powerful role, not open a student's document?
- What do stubbed-model unit tests prove, and what can only the e2e suite against a real MongoDB prove?
