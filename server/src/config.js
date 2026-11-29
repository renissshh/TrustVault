import path from 'node:path';

const env = process.env;
if (!env.JWT_SECRET || !env.VAULT_KEY) {
  console.error('Missing JWT_SECRET or VAULT_KEY in server/.env - run "npm run setup" in the project folder.');
  process.exit(1);
}

if (!/^[0-9a-f]{64}$/i.test(env.VAULT_KEY)) {
  console.error('VAULT_KEY must be 64 hex characters (32 random bytes).');
  process.exit(1);
}

if (env.QUEUE === 'sqs' && (!env.SQS_QUEUE_URL || !['db', 's3'].includes(env.FILE_STORE))) {
  console.error('QUEUE=sqs needs SQS_QUEUE_URL, and FILE_STORE=db or s3 so the worker can read the files. See DEPLOY.md.');
  process.exit(1);
}

if (env.FILE_STORE === 's3' && !env.S3_BUCKET) {
  console.error('FILE_STORE=s3 needs S3_BUCKET (and AWS_REGION plus AWS credentials or an IAM role). See DEPLOY.md.');
  process.exit(1);
}

export default {
  port: Number(env.PORT || 5000),
  mongoUri: env.MONGO_URI || 'mongodb://127.0.0.1:27017/trustvault',
  appUrl: env.APP_URL || 'http://localhost:5173',
  jwtSecret: env.JWT_SECRET,
  vaultKey: Buffer.from(env.VAULT_KEY, 'hex'),
  smtp: { host: env.SMTP_HOST || 'smtp.gmail.com', port: Number(env.SMTP_PORT || 465), user: env.SMTP_USER, pass: env.SMTP_PASS },
  // Hosted email over HTTPS (Brevo), for hosts that block SMTP. MAIL_FROM must be a sender verified in Brevo.
  brevoKey: env.BREVO_API_KEY,
  mailFrom: env.MAIL_FROM || env.SMTP_USER,
  // Which backend in lib/crypto.js STORES keeps the encrypted files: disk (default), db = MongoDB GridFS for hosts whose
  // disk is wiped on every restart, s3 = an S3 bucket with SSE-KMS. Region and credentials come from the AWS SDK's usual
  // sources (AWS_REGION, AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, or the IAM role on EC2/ECS).
  fileStore: ['db', 's3'].includes(env.FILE_STORE) ? env.FILE_STORE : 'disk',
  s3: { bucket: env.S3_BUCKET, kmsKeyId: env.S3_KMS_KEY_ID || undefined }, // no key id = the account's aws/s3 KMS key
  // KMS key (id, ARN or alias/...) that wraps each file's data key. Empty = VAULT_KEY wraps them (lib/crypto.js).
  kmsKeyId: env.KMS_KEY_ID || undefined,
  // Where document checks run: inline = in the API process (default), sqs = a worker fed by this SQS queue (lib/queue.js).
  queue: env.QUEUE === 'sqs' ? 'sqs' : 'inline',
  sqsQueueUrl: env.SQS_QUEUE_URL,
  // Daily ledger anchor in an S3 bucket with Object Lock (lib/anchor.js). Empty = off.
  anchor: { bucket: env.ANCHOR_BUCKET, retainDays: Number(env.ANCHOR_RETAIN_DAYS || 365) },
  // Number of proxies in front of the server on a hosting platform (0 = only a local one).
  trustProxy: Number(env.TRUST_PROXY) || 'loopback',
  // Laptop demos: show the saved dev emails on a Mailbox page. Off unless asked for, and never with a real email service.
  demoMailbox: env.DEMO_MAILBOX === '1' && !env.SMTP_USER && !env.BREVO_API_KEY,
  // Laptop demos: the made-up @trustvault.demo accounts cannot receive email, so they skip the email code
  // (password + Authenticator still apply). Only when asked for and only while the site runs on localhost.
  demoSkipEmail: env.DEMO_SKIP_EMAIL === '1' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(env.APP_URL || 'http://localhost:5173'),
  // Secret sign-up codes: only people who know them can create a Faculty or an Administrator account.
  facultyCode: env.FACULTY_CODE || '',
  adminCode: env.ADMIN_CODE || '',
  sessionMinutes: Number(env.SESSION_MINUTES || 60),
  // Where encrypted files, dev emails and the OCR cache live (tests point this at a temp folder).
  dataDir: env.DATA_DIR || path.join(import.meta.dirname, '..'),
};
