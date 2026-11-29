// Ledger anchoring. The hash chain shows partial edits, but someone with write access to MongoDB could rebuild the
// whole chain with fresh hashes. So once a day the newest block's index and hash are written to an S3 bucket with
// Object Lock (compliance mode): nobody, not even the AWS account's root user, can change or delete them before the
// retention date. The integrity check then compares the chain with those saved hashes.
// Turn it on with ANCHOR_BUCKET (a bucket created with Object Lock enabled); off by default.
import config from '../config.js';

export function s3Anchors(client, sdk, { bucket: Bucket, retainDays }) {
  return {
    async put(head, at = new Date()) {
      const Key = `ledger/${at.toISOString().slice(0, 10)}.json`; // one per day; a second write that day is a new version
      await client.send(new sdk.PutObjectCommand({
        Bucket, Key, ContentType: 'application/json', Body: JSON.stringify({ index: head.index, hash: head.hash, at }),
        ObjectLockMode: 'COMPLIANCE', ObjectLockRetainUntilDate: new Date(at.getTime() + retainDays * 864e5),
      }));
      return Key;
    },
    // ponytail: one ListObjectsV2 page = the oldest 1,000 days; use ContinuationToken once there are more.
    async list(limit = 30) {
      const { Contents = [] } = await client.send(new sdk.ListObjectsV2Command({ Bucket, Prefix: 'ledger/' }));
      const keys = Contents.map((c) => c.Key).sort().slice(-limit);
      return Promise.all(keys.map(async (Key) =>
        JSON.parse(await (await client.send(new sdk.GetObjectCommand({ Bucket, Key }))).Body.transformToString())));
    },
  };
}

// Every saved anchor must still match the block at its index.
export const anchorProblems = (anchors, blocks) => {
  const hashes = new Map(blocks.map((b) => [b.index, b.hash]));
  return anchors.filter((a) => hashes.get(a.index) !== a.hash).map((a) => `Anchor of ${String(a.at).slice(0, 10)}: block #${a.index} ${
    hashes.has(a.index) ? 'no longer matches the hash saved in S3' : 'is missing'}`);
};

let anchors = null;
if (config.anchor.bucket) {
  const sdk = await import('@aws-sdk/client-s3');
  anchors = s3Anchors(new sdk.S3Client({}), sdk, config.anchor);
}
export { anchors };
