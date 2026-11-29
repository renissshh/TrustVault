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
export function encrypt(buf) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.vaultKey, iv);
  const data = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function decrypt(buf) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.vaultKey, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
}

export const encryptText = (text) => encrypt(Buffer.from(text)).toString('base64');
export const decryptText = (text) => decrypt(Buffer.from(text, 'base64')).toString();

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
const store = STORES[config.fileStore];
if (config.fileStore === 'disk') await fs.mkdir(dir, { recursive: true });

// Encrypt-then-store under a random name; the name says nothing about the owner or the document.
export async function storeFile(buf) {
  const name = `${randomToken(16)}.enc`;
  await store.put(name, encrypt(buf));
  return name;
}

export const readFile = async (name) => decrypt(await store.get(name));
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
