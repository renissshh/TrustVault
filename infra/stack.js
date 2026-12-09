// The AWS side of TrustVault as code (AWS CDK, synthesised to CloudFormation). One stack:
//   - a KMS key (yearly automatic rotation) that wraps each file's data key       -> KMS_KEY_ID, S3_KMS_KEY_ID
//   - the files bucket: private, TLS only, SSE-KMS with that key                   -> FILE_STORE=s3, S3_BUCKET
//   - the check queue + dead-letter queue (3 tries)                                -> QUEUE=sqs, SQS_QUEUE_URL
//   - the ledger anchor bucket with Object Lock in compliance mode                 -> ANCHOR_BUCKET
//   - one IAM user for the server with only the permissions the code uses
// Stateful resources are kept (RETAIN) if the stack is deleted: deleting the stack must never delete documents.
import { Stack, Duration, RemovalPolicy, CfnOutput } from 'aws-cdk-lib';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as iam from 'aws-cdk-lib/aws-iam';

export class TrustVaultStack extends Stack {
  constructor(scope, id, { anchorRetainDays = 365, ...props } = {}) {
    super(scope, id, props);
    const keep = RemovalPolicy.RETAIN;

    const key = new kms.Key(this, 'FileKey', {
      alias: 'alias/trustvault', description: 'Wraps the data key of every TrustVault file', enableKeyRotation: true, removalPolicy: keep,
    });

    const files = new s3.Bucket(this, 'Files', {
      encryption: s3.BucketEncryption.KMS, encryptionKey: key, bucketKeyEnabled: true, // bucket key: fewer KMS calls
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, removalPolicy: keep,
    });

    const deadLetters = new sqs.Queue(this, 'ChecksDeadLetter', { retentionPeriod: Duration.days(14), enforceSSL: true });
    const checks = new sqs.Queue(this, 'Checks', {
      visibilityTimeout: Duration.minutes(5), // longer than the slowest OCR run, or a running check is handed out twice
      deadLetterQueue: { queue: deadLetters, maxReceiveCount: 3 }, enforceSSL: true,
    });

    const anchors = new s3.Bucket(this, 'LedgerAnchors', {
      objectLockEnabled: true, objectLockDefaultRetention: s3.ObjectLockRetention.compliance(Duration.days(anchorRetainDays)),
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, removalPolicy: keep,
    });

    // The server runs outside AWS (Render), so it signs in as an IAM user. Create its access key in the console;
    // it is not created here so it never appears in CloudFormation templates or outputs.
    // Written out by hand instead of CDK's grant*() helpers, which add more (legal holds, tagging, kms:ReEncrypt*).
    const server = new iam.User(this, 'Server');
    const allow = (actions, ...resources) => server.addToPolicy(new iam.PolicyStatement({ actions, resources }));
    allow(['s3:PutObject', 's3:GetObject', 's3:DeleteObject'], files.arnForObjects('*'));
    allow(['kms:GenerateDataKey', 'kms:Decrypt'], key.keyArn); // envelope keys (lib/crypto.js) and SSE-KMS
    allow(['sqs:SendMessage', 'sqs:ReceiveMessage', 'sqs:DeleteMessage'], checks.queueArn);
    // Anchors: write (with a retention date, which compliance mode only lets you extend), read and list. No delete.
    allow(['s3:PutObject', 's3:PutObjectRetention', 's3:GetObject'], anchors.arnForObjects('*'));
    allow(['s3:ListBucket'], anchors.bucketArn);

    const out = (name, value) => new CfnOutput(this, name, { value });
    out('S3_BUCKET', files.bucketName);
    out('KMS_KEY_ID', key.keyArn);
    out('SQS_QUEUE_URL', checks.queueUrl);
    out('ANCHOR_BUCKET', anchors.bucketName);
    out('SERVER_USER', server.userName);
  }
}
