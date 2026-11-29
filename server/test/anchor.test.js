import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
process.env.VAULT_KEY ||= '11'.repeat(32);
const sdk = await import('@aws-sdk/client-s3');
const { s3Anchors, anchorProblems } = await import('../src/lib/anchor.js');

test('anchor: written once a day with Object Lock in compliance mode, and read back newest last', async () => {
  // ponytail: an in-memory bucket stands in for S3 Object Lock; a real-bucket check is a manual step in DEPLOY.md.
  const objects = new Map();
  const puts = [];
  const client = {
    send: async (cmd) => {
      assert.equal(cmd.input.Bucket, 'tv-anchors');
      if (cmd instanceof sdk.PutObjectCommand) { puts.push(cmd.input); objects.set(cmd.input.Key, cmd.input.Body); }
      if (cmd instanceof sdk.ListObjectsV2Command) return { Contents: [...objects.keys()].reverse().map((Key) => ({ Key })) };
      if (cmd instanceof sdk.GetObjectCommand) return { Body: { transformToString: async () => objects.get(cmd.input.Key) } };
      return {};
    },
  };
  const anchors = s3Anchors(client, sdk, { bucket: 'tv-anchors', retainDays: 365 });
  const day1 = new Date('2026-11-29T18:30:00Z');
  const day2 = new Date('2026-11-30T18:30:00Z');
  assert.equal(await anchors.put({ index: 7, hash: 'h7' }, day1), 'ledger/2026-11-29.json');
  await anchors.put({ index: 9, hash: 'h9' }, day2);

  assert.equal(puts[0].ObjectLockMode, 'COMPLIANCE');
  assert.equal(puts[0].ObjectLockRetainUntilDate.toISOString(), '2027-11-29T18:30:00.000Z', 'kept for 365 days');
  const saved = await anchors.list();
  assert.deepEqual(saved.map((a) => a.index), [7, 9], 'sorted by day');
  assert.deepEqual(await anchors.list(1).then((l) => l.map((a) => a.hash)), ['h9'], 'the limit keeps the newest');
});

test('anchor check: a rebuilt chain is caught even though every link is valid', () => {
  const anchors = [{ index: 1, hash: 'b1', at: '2026-11-29T00:00:00Z' }, { index: 3, hash: 'b3', at: '2026-11-30T00:00:00Z' }];
  const chain = [{ index: 0, hash: 'b0' }, { index: 1, hash: 'b1' }, { index: 2, hash: 'b2' }, { index: 3, hash: 'b3' }];
  assert.deepEqual(anchorProblems(anchors, chain), []);

  const rebuilt = chain.map((b) => (b.index >= 1 ? { ...b, hash: `new-${b.index}` } : b)); // edit block 1, recompute the rest
  assert.deepEqual(anchorProblems(anchors, rebuilt), [
    'Anchor of 2026-11-29: block #1 no longer matches the hash saved in S3',
    'Anchor of 2026-11-30: block #3 no longer matches the hash saved in S3',
  ]);
  assert.deepEqual(anchorProblems(anchors, chain.slice(0, 2)), ['Anchor of 2026-11-30: block #3 is missing'], 'blocks deleted from the end');
});
