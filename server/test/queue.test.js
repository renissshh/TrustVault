import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
const sdk = await import('@aws-sdk/client-sqs');
const { sqsQueue } = await import('../src/lib/queue.js');
const { Document } = await import('../src/models.js');
const { handleCheckJob } = await import('../src/jobs.js');

// ponytail: an in-memory queue stands in for SQS (no AWS account here); a real-queue check is a manual step in DEPLOY.md.
function fakeSqs() {
  const messages = [];
  const deleted = [];
  let n = 0;
  const client = {
    send: async (cmd) => {
      assert.equal(cmd.input.QueueUrl, 'https://sqs.test/checks');
      if (cmd instanceof sdk.SendMessageCommand) messages.push({ MessageId: `m${++n}`, ReceiptHandle: `r${n}`, Body: cmd.input.MessageBody });
      if (cmd instanceof sdk.ReceiveMessageCommand) return { Messages: messages.splice(0, cmd.input.MaxNumberOfMessages) };
      if (cmd instanceof sdk.DeleteMessageCommand) deleted.push(cmd.input.ReceiptHandle);
      return {};
    },
  };
  return { messages, deleted, queue: sqsQueue(client, sdk, 'https://sqs.test/checks') };
}

test('queue: a handled job is deleted, a failed one is left for SQS to deliver again', async () => {
  const { messages, deleted, queue } = fakeSqs();
  await queue.send({ docId: 'a' });
  await queue.send({ docId: 'b' });
  assert.deepEqual(JSON.parse(messages[0].Body), { docId: 'a' }, 'only the id travels, never the file or its number');

  const seen = [];
  assert.equal(await queue.receive(async (job) => { seen.push(job.docId); }), 1);
  assert.deepEqual(deleted, ['r1']);
  assert.equal(await queue.receive(async () => { throw new Error('OCR crashed'); }), 1);
  assert.deepEqual(deleted, ['r1'], 'the failed message was not deleted');
  assert.equal(await queue.receive(async () => {}), 0, 'an empty poll returns 0');
  assert.deepEqual(seen, ['a']);
});

test('worker job: only documents still waiting for their check are checked', async () => {
  const real = Document.findById;
  const asked = [];
  Document.findById = async (id) => { asked.push(id); return id === '64b7f0c2a1e4d3b2c1a0f9e8' ? { autoCheck: { state: 'done' } } : null; };
  try {
    await handleCheckJob({ docId: '64b7f0c2a1e4d3b2c1a0f9e8' }); // already done (SQS delivered it twice): no OCR
    await handleCheckJob({ docId: '64b7f0c2a1e4d3b2c1a0f9e9' }); // deleted meanwhile
    await handleCheckJob({ docId: { $ne: null } }); // malformed: skipped without a query
    await handleCheckJob();
    assert.deepEqual(asked, ['64b7f0c2a1e4d3b2c1a0f9e8', '64b7f0c2a1e4d3b2c1a0f9e9']);
  } finally {
    Document.findById = real;
  }
});
