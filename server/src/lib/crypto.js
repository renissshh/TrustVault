import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import config from '../config.js';
import { httpError } from './util.js';

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
export const randomCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');

// AES-256-GCM: [12-byte IV][16-byte auth tag][ciphertext]. The tag also detects tampering.
// The key is VAULT_KEY unless a file's own data key is given (see envelope encryption below).
export function encrypt(buf, key = config.vaultKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function decrypt(buf, key = config.vaultKey) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
}

// ponytail: short texts (document numbers, OCR words) still use VAULT_KEY directly; files use envelope encryption.
export const encryptText = (text) => encrypt(Buffer.from(text)).toString('base64');
export const decryptText = (text) => decrypt(Buffer.from(text, 'base64')).toString();

// ---------- Envelope encryption for stored files ----------
// Every file gets its own random 256-bit data key. The file is encrypted with that key, and the key is kept next to the
// file "wrapped" (encrypted) by a key-encryption key: an AWS KMS key when KMS_KEY_ID is set, otherwise VAULT_KEY.
// With KMS the master key never leaves AWS, every unwrap is logged in CloudTrail, and rotating it re-wraps small keys
// instead of re-encrypting every file.
// Layout: "TV2" | wrapper id (1 byte) | wrapped-key length (2 bytes) | wrapped key | [IV|tag|ciphertext]
// Files stored before this change have no header and are still read with VAULT_KEY.
const MAGIC = Buffer.from('TV2');

// newKey() -> { key, wrapped }; unwrap(wrapped) -> key. The id is written into each file, so old files stay readable
// after the active wrapper changes.
const localWrapper = {
  id: 1,
  newKey: async () => { const key = crypto.randomBytes(32); return { key, wrapped: encrypt(key) }; },
  unwrap: async (wrapped) => decrypt(wrapped),
};
export function kmsWrapper(client, sdk, KeyId) {
  return {
    id: 2,
    newKey: async () => {
      const r = await client.send(new sdk.GenerateDataKeyCommand({ KeyId, KeySpec: 'AES_256' }));
      return { key: Buffer.from(r.Plaintext), wrapped: Buffer.from(r.CiphertextBlob) };
    },
    unwrap: async (wrapped) => Buffer.from((await client.send(new sdk.DecryptCommand({ KeyId, CiphertextBlob: wrapped }))).Plaintext),
  };
}
export const WRAPPERS = { 1: localWrapper };
if (config.kmsKeyId) {
  const sdk = await import('@aws-sdk/client-kms');
  WRAPPERS[2] = kmsWrapper(new sdk.KMSClient({}), sdk, config.kmsKeyId);
}
const active = WRAPPERS[2] ?? localWrapper; // new files: KMS when configured

export async function seal(buf, wrapper = active) {
  const { key, wrapped } = await wrapper.newKey();
  const len = Buffer.alloc(2);
  len.writeUInt16BE(wrapped.length);
  return Buffer.concat([MAGIC, Buffer.from([wrapper.id]), len, wrapped, encrypt(buf, key)]);
}

export async function unseal(blob) {
  if (!blob.subarray(0, 3).equals(MAGIC)) return decrypt(blob); // stored before envelope encryption
  const wrapper = WRAPPERS[blob[3]];
  const end = 6 + blob.readUInt16BE(4);
  try {
    if (!wrapper) throw new Error(`This file's key is wrapped by key type ${blob[3]}, which is not configured (KMS_KEY_ID?).`);
    return decrypt(blob.subarray(end), await wrapper.unwrap(blob.subarray(6, end)));
  } catch (e) {
    try { return decrypt(blob); } catch { throw e; } // 1 in 2^24: an old file whose random IV starts with "TV2"
  }
}

// ---------- Storage backends ----------
// Every backend has the same three methods and only ever sees encrypted bytes: put(name, data), get(name) -> Buffer,
// remove(name) (no error if the file is already gone). FILE_STORE picks one; adding S3 means adding one entry here.
const dir = path.join(config.dataDir, 'storage');
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'vault' });

export const STORES = {
  // server/storage on this machine's disk (the default)
  disk: {
    put: (name, data) => fs.writeFile(path.join(dir, name), data),
    get: (name) => fs.readFile(path.join(dir, name)),
    remove: (name) => fs.rm(path.join(dir, name), { force: true }),
  },
  // MongoDB GridFS (FILE_STORE=db), for hosts whose disk is wiped on every restart
  db: {
    put: (name, data) => new Promise((done, failed) => bucket().openUploadStream(name).on('finish', done).on('error', failed).end(data)),
    get: async (name) => Buffer.concat(await bucket().openDownloadStreamByName(name).toArray()),
    remove: async (name) => { for await (const file of bucket().find({ filename: name })) await bucket().delete(file._id); },
  },
};

// S3 (FILE_STORE=s3). Files are already AES-256-GCM encrypted here; SSE-KMS adds AWS's encryption at rest, and every
// use of the KMS key shows up in CloudTrail. The SDK is loaded only when this backend is chosen.
export function s3Store(client, sdk, { bucket: Bucket, kmsKeyId }) {
  return {
    put: (Key, Body) => client.send(new sdk.PutObjectCommand({ Bucket, Key, Body, ServerSideEncryption: 'aws:kms', SSEKMSKeyId: kmsKeyId })),
    get: async (Key) => Buffer.from(await (await client.send(new sdk.GetObjectCommand({ Bucket, Key }))).Body.transformToByteArray()),
    remove: (Key) => client.send(new sdk.DeleteObjectCommand({ Bucket, Key })), // S3 deletes succeed even if the key is gone
  };
}
if (config.fileStore === 's3') {
  const sdk = await import('@aws-sdk/client-s3');
  STORES.s3 = s3Store(new sdk.S3Client({}), sdk, config.s3);
}
const store = STORES[config.fileStore];
if (config.fileStore === 'disk') await fs.mkdir(dir, { recursive: true });

// Encrypt-then-store under a random name; the name says nothing about the owner or the document.
export async function storeFile(buf) {
  const name = `${randomToken(16)}.enc`;
  await store.put(name, await seal(buf));
  return name;
}

export const readFile = async (name) => unseal(await store.get(name));
export const removeFile = (name) => store.remove(name);

// Decrypts a document and proves it still matches the hash recorded at upload.
export async function openDocument(doc) {
  const buf = await readFile(doc.storedName).catch(() => null);
  if (!buf || sha256(buf) !== doc.sha256) {
    if (!doc.tampered) await doc.updateOne({ tampered: true });
    throw httpError(409, 'Integrity check failed: this file was modified or corrupted on the server.');
  }
  return buf;
}
