import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { TrustVaultStack } from '../stack.js';

// Synthesises the CloudFormation template locally (no AWS account needed) and checks the security-relevant settings.
const template = Template.fromStack(new TrustVaultStack(new App(), 'Test', { anchorRetainDays: 30 }));
const resources = (type) => Object.values(template.findResources(type));
const allPolicyActions = () => resources('AWS::IAM::Policy')
  .flatMap((p) => p.Properties.PolicyDocument.Statement).flatMap((s) => [].concat(s.Action));

test('KMS key rotates and is kept if the stack is deleted', () => {
  template.hasResource('AWS::KMS::Key', { Properties: { EnableKeyRotation: true }, DeletionPolicy: 'Retain' });
});

test('both buckets are private and refuse plain HTTP; the files bucket uses SSE-KMS', () => {
  const buckets = resources('AWS::S3::Bucket');
  assert.equal(buckets.length, 2);
  for (const b of buckets) {
    assert.deepEqual(b.Properties.PublicAccessBlockConfiguration,
      { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });
    assert.equal(b.DeletionPolicy, 'Retain', 'deleting the stack never deletes files or anchors');
  }
  template.hasResourceProperties('AWS::S3::Bucket', { BucketEncryption: { ServerSideEncryptionConfiguration: [
    Match.objectLike({ ServerSideEncryptionByDefault: Match.objectLike({ SSEAlgorithm: 'aws:kms' }) })] } });
  const denyHttp = resources('AWS::S3::BucketPolicy').filter((p) => p.Properties.PolicyDocument.Statement
    .some((s) => s.Effect === 'Deny' && s.Condition?.Bool?.['aws:SecureTransport'] === 'false'));
  assert.equal(denyHttp.length, 2);
});

test('anchor bucket: Object Lock in compliance mode for the chosen number of days', () => {
  template.hasResourceProperties('AWS::S3::Bucket', {
    ObjectLockEnabled: true,
    ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 30 } } },
  });
});

test('check queue: 5-minute visibility and a dead-letter queue after 3 tries', () => {
  template.hasResourceProperties('AWS::SQS::Queue', {
    VisibilityTimeout: 300, RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
  });
});

test('server user: exactly the actions the code uses, nothing that deletes anchors or lifts Object Lock', () => {
  assert.deepEqual([...new Set(allPolicyActions())].sort(), [
    'kms:Decrypt', 'kms:GenerateDataKey',
    's3:DeleteObject', 's3:GetObject', 's3:ListBucket', 's3:PutObject', 's3:PutObjectRetention',
    'sqs:DeleteMessage', 'sqs:ReceiveMessage', 'sqs:SendMessage',
  ]);
  const deletes = resources('AWS::IAM::Policy').flatMap((p) => p.Properties.PolicyDocument.Statement)
    .filter((s) => [].concat(s.Action).includes('s3:DeleteObject'));
  assert.equal(deletes.length, 1);
  assert.match(JSON.stringify(deletes[0].Resource), /Files/, 'only the files bucket allows delete, never the anchors');
  assert.equal(resources('AWS::IAM::AccessKey').length, 0, 'no access key in the template');
});
