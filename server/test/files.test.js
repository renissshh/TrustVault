import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { compress, compressTo, mergeSides, sniffType, watermark } from '../src/lib/files.js';

// Random pixels compress badly, so these PNGs are reliably larger than the limits used below.
const noisyPng = (width, height) =>
  sharp(crypto.randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).png().toBuffer();

test('compressTo: a file already under the limit is returned untouched', async () => {
  const png = await noisyPng(50, 50);
  const r = await compressTo(png, 'image/png', png.length);
  assert.equal(r.buf, png);
  assert.equal(r.ext, 'png');
  assert.equal(r.fits, true);
});

test('compressTo: a photo smaller than 320 px is still re-encoded as JPEG to fit', async () => {
  // Before the fix the resize loop never ran for such photos: the original PNG came back, named .jpg.
  const png = await noisyPng(300, 300);
  const r = await compressTo(png, 'image/png', 40 * 1024);
  assert.equal(sniffType(r.buf), 'image/jpeg');
  assert.equal(r.ext, 'jpg');
  assert.equal(r.fits, true);
  assert.ok(r.buf.length <= 40 * 1024);
});

test('compressTo: a large photo is shrunk below the limit and never enlarged', async () => {
  const png = await noisyPng(1200, 800);
  const r = await compressTo(png, 'image/png', 60 * 1024);
  assert.equal(r.fits, true);
  assert.ok(r.buf.length <= 60 * 1024);
  const { width, height } = await sharp(r.buf).metadata();
  assert.ok(width <= 1200 && height <= 800);
  assert.equal(Math.round((width / height) * 10), 15); // aspect ratio kept
});

test('compressTo: an impossible limit reports fits: false but still returns a smaller JPEG', async () => {
  const png = await noisyPng(400, 400);
  const r = await compressTo(png, 'image/png', 1024);
  assert.equal(r.fits, false);
  assert.equal(sniffType(r.buf), 'image/jpeg');
  assert.ok(r.buf.length < png.length);
});

test('compress: "original" keeps the bytes and the extension', async () => {
  const png = await noisyPng(40, 40);
  assert.deepEqual(await compress(png, 'image/png', 'original'), { buf: png, ext: 'png' });
});

test('mergeSides: two photos become one image, front above back with a 24 px gap', async () => {
  const front = await noisyPng(400, 250);
  const back = await noisyPng(300, 200);
  const { buf, mime } = await mergeSides(front, 'image/png', back, 'image/png');
  assert.equal(mime, 'image/jpeg');
  const { width, height } = await sharp(buf).metadata();
  assert.equal(width, 400);
  assert.equal(height, 250 + 24 + 200);
});

test('mergeSides: a PDF with a photo is refused with a 400', async () => {
  const png = await noisyPng(40, 40);
  await assert.rejects(mergeSides(Buffer.from('%PDF-1.7'), 'application/pdf', png, 'image/png'), { status: 400 });
});

test('watermark: a photo keeps its size, gets visibly marked, and odd characters in the label are safe', async () => {
  const photo = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#ffffff' } }).png().toBuffer();
  // "&" and "<" would break the SVG overlay if the label were not escaped.
  const out = await watermark(photo, 'image/png', 'Shared with a&b<x>@example.com | 2026-12-01 10:00 UTC');
  const { width, height } = await sharp(out).metadata();
  assert.deepEqual([width, height], [600, 400]);
  const { channels } = await sharp(out).stats();
  assert.ok(channels[1].min < 250, 'some pixels are no longer white');
});

test('watermark: a PDF keeps every page and gains the label text', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  pdf.addPage([400, 600]);
  const src = Buffer.from(await pdf.save());
  const out = await watermark(src, 'application/pdf', 'viewer@example.com | 2026-12-01 10:00 UTC');
  const marked = await PDFDocument.load(out);
  assert.equal(marked.getPageCount(), 2);
  assert.ok(out.length > src.length);
  assert.notEqual(Buffer.compare(out, src), 0);
});
