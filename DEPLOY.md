# Putting TrustVault on the internet for free

This guide uses three free services. None of them asks for a bank card.

| Part | Service | Free plan |
|---|---|---|
| Website and API | [Render](https://render.com) | One web service. Sleeps after 15 minutes without visitors; the next visit takes about a minute to wake it. |
| Database and encrypted files | [MongoDB Atlas](https://www.mongodb.com/atlas) | 512 MB, kept permanently. |
| Email (sign-in codes) | [Brevo](https://www.brevo.com) | 300 emails a day. |

This setup is for **demonstrations with sample documents**. It has one encryption key and no backups, so the site shows a "Demo site" notice on the sign-up and upload forms.

## 1. Database: MongoDB Atlas

1. Sign up at mongodb.com/atlas and create a **free (M0)** cluster in **Singapore** (the same region as the site). Untick "Preload sample dataset".
2. **Database Access**: add a user with a long random password. Write both down.
3. **Network Access**: add the address `0.0.0.0/0` (Render's free plan has no fixed address).
4. **Connect → Drivers**: copy the connection string. Put your password in it and add the database name before the `?`:

   ```
   mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/trustvault?retryWrites=true&w=majority
   ```

## 2. Email: Brevo

1. Sign up at brevo.com.
2. **Senders, Domains & Dedicated IPs → Senders**: add the address the emails should come from and confirm it from your inbox.
3. **SMTP & API → API keys**: create a key and copy it.

## 3. A vault key

Run this once on your computer and keep the result private. If this key is lost, every uploaded file is unreadable.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 4. Website: Render

1. Sign up at render.com with your GitHub account.
2. **New → Blueprint**, choose the TrustVault repository. Render reads [`render.yaml`](render.yaml).
3. Fill in the values it asks for:

   | Name | Value |
   |---|---|
   | `MONGO_URI` | the connection string from step 1 |
   | `BREVO_API_KEY` | the key from step 2 |
   | `MAIL_FROM` | the sender address you confirmed in Brevo |
   | `VAULT_KEY` | the key from step 3 |
   | `APP_URL` | the site's address, for example `https://trustvault.onrender.com` (no slash at the end) |

4. Click **Apply**. The first build takes a few minutes.

If Render gives the site a different address than you typed in `APP_URL`, correct it under **Environment** and save; links in emails and QR codes use it.

## 5. The first admin

Create your account on the live site, then run this on your computer with the same connection string:

```bash
MONGO_URI="mongodb+srv://..." npm run make-admin -- you@example.com
```

Sign out and in again. After that you can invite other admins and verifiers from the Admin screen.

## What the settings do

| Setting | Effect |
|---|---|
| `FILE_STORE=db` | Encrypted files are kept in MongoDB instead of `server/storage`, because a free host wipes its disk on every restart. |
| `KMS_KEY_ID` | Optional. Each file's own data key is wrapped by this AWS KMS key instead of `VAULT_KEY`. Keep `VAULT_KEY` set: files stored earlier still use it. Needs `kms:GenerateDataKey` and `kms:Decrypt` on the key (same policy as below). |
| `QUEUE=sqs`, `SQS_QUEUE_URL` | Optional. Document checks (OCR) run in a separate worker fed by an SQS queue. See "Optional: checks in a worker (SQS)" below. |
| `ANCHOR_BUCKET`, `ANCHOR_RETAIN_DAYS` | Optional. Once a day the newest ledger hash is saved in this S3 bucket with Object Lock, and the integrity check compares the chain with it. See "Optional: ledger anchors in S3" below. |
| `FILE_STORE=s3`, `S3_BUCKET`, `S3_KMS_KEY_ID` | Encrypted files are kept in an S3 bucket with SSE-KMS. See "Optional: files in Amazon S3" below. |
| `TRUST_PROXY=1` | The server trusts the host's proxy, so cookies are marked secure and limits count per visitor. |
| `BREVO_API_KEY`, `MAIL_FROM` | Email goes out over HTTPS. Free hosts block ordinary SMTP. |
| `VITE_DEMO=1` | Shows the "Demo site" notice. Remove it and redeploy to hide the notice. |
| `LOG_LEVEL` | Optional. Server logs are one JSON line per event (pino); `debug` shows more, `warn` shows less. Default `info`. |

## Optional: files in Amazon S3

TrustVault encrypts every file (AES-256-GCM) before storing it. With `FILE_STORE=s3` the encrypted file goes to an S3
bucket, and S3 encrypts it again at rest with a KMS key (SSE-KMS), so each use of the key is logged in CloudTrail.

1. Create a bucket in the region you deploy to (e.g. `ap-south-1`). Keep **Block all public access** on.
2. Optional: create a KMS key (e.g. alias `trustvault`). Without one, S3 uses the account's `aws/s3` key.
3. Create an IAM user (or a role, on EC2/ECS) for the server, allowed only this:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"], "Resource": "arn:aws:s3:::YOUR-BUCKET/*" },
       { "Effect": "Allow", "Action": ["kms:GenerateDataKey", "kms:Decrypt"], "Resource": "YOUR-KMS-KEY-ARN" }
     ]
   }
   ```
4. Set `FILE_STORE=s3`, `S3_BUCKET`, `AWS_REGION`, and (for an IAM user) `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.
   Add `S3_KMS_KEY_ID` if you made your own key. Never commit these values.
5. Upload a document, then check in the S3 console that the object exists and shows "AWS-KMS" encryption.

Files already stored on disk or in MongoDB are not moved: switch before real users upload, or copy them over first.

## Optional: checks in a worker (SQS)

OCR is the heaviest thing the server does. By default it runs inside the API process after the upload reply. With
`QUEUE=sqs` the API only sends `{ "docId": "..." }` to an SQS queue, and `npm run worker` (in `server/`) runs the checks.

1. Create a standard SQS queue (e.g. `trustvault-checks`) with a visibility timeout of 5 minutes, and a dead-letter
   queue with "maximum receives" 3, so a document that always crashes OCR stops being retried.
2. Allow the API `sqs:SendMessage` and the worker `sqs:ReceiveMessage` and `sqs:DeleteMessage` on that queue.
3. Files must be in shared storage, so set `FILE_STORE=s3` (or `db`). The worker uses the same `.env` as the API.
4. Set `QUEUE=sqs` and `SQS_QUEUE_URL` for both, start the API, then start one or more workers with `npm run worker`.
5. Upload a document: it shows "Checking..." until a worker picks it up. If the queue cannot be reached, the API logs
   it and runs the check itself, so no document waits forever.

Render's free plan has no background workers; run the worker on EC2/ECS, or a paid Render worker.

## Optional: ledger anchors in S3

The ledger is a hash chain in MongoDB, so editing one record breaks the chain. But someone who can write to the
database could rebuild the whole chain. Anchors close that gap: once a day the newest block's index and hash are saved
in S3 under Object Lock, where nobody can change or delete them until the retention date.

1. Create a **new** bucket with **Object Lock enabled** (this is only possible at creation; it also turns on versioning).
   Keep **Block all public access** on.
2. Allow the server `s3:PutObject`, `s3:GetObject` and `s3:ListBucket` on it. Do not give it `s3:BypassGovernanceRetention`
   or any delete permission.
3. Set `ANCHOR_BUCKET` (and optionally `ANCHOR_RETAIN_DAYS`, default 365) plus the usual AWS region and credentials.
4. After the first background run (10 seconds after start-up), a `ledger/<date>.json` object appears. Admin → Integrity
   check now also compares the chain with the last 30 anchors.

Compliance mode cannot be shortened, even by the AWS root user. Try it with `ANCHOR_RETAIN_DAYS=1` first.

## All AWS resources at once (CDK)

`infra/` describes every AWS resource from the optional sections above as code (AWS CDK, which produces a
CloudFormation template): the KMS key, the files bucket, the check queue with its dead-letter queue, the ledger anchor
bucket, and one IAM user for the server with only the permissions the code uses. Stateful resources are kept if the
stack is ever deleted.

```bash
cd infra
npm ci
npm test                      # checks the template's security settings, no AWS account needed
npx cdk synth                 # prints the CloudFormation template
# with AWS credentials for your account (e.g. "aws configure"), once per account and region:
npx cdk bootstrap
npx cdk deploy -c anchorRetainDays=1    # try with 1-day anchors first; compliance mode cannot be shortened
```

The deploy prints `S3_BUCKET`, `KMS_KEY_ID`, `SQS_QUEUE_URL`, `ANCHOR_BUCKET` and `SERVER_USER`. In the IAM console,
create an access key for that user and put it, with those values, in the host's environment (see the table above):
`FILE_STORE=s3`, `S3_BUCKET`, `KMS_KEY_ID`, `S3_KMS_KEY_ID` (same key), `QUEUE=sqs`, `SQS_QUEUE_URL`, `ANCHOR_BUCKET`,
`AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`. The access key is not created by the stack, so it never
appears in a template or an output.
