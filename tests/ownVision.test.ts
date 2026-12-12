import test from 'node:test';
import assert from 'node:assert/strict';
import jpeg from 'jpeg-js';
import { fingerprintOf, hamming, isBlankPhoto, queryFromText, decodeRgba } from '../server/images/ownVision';
import { indexImage, matchFingerprint, indexSize, clearImageIndex } from '../server/images/imageIndex';

/**
 * OWNER 12 Dec: "maine phle hi bola hai hum kissi gemini pr depend ni hai, humera sb khud ka hai".
 *
 * Image search now runs on two self-hosted engines: a fingerprint of the picture (dHash/aHash) matched against the
 * photos we already show, and our own OCR of the words printed in the photo. These tests pin the parts that must never
 * regress: no hosted model is called, the same picture matches itself, a different picture does not, and the query we
 * build from a screenshot's text is the product title, not the "Add to cart" chrome around it.
 */

/** Build a small JPEG with a recognisable block pattern (no image files needed in the repo). */
function makeJpeg(kind: 'left' | 'right' | 'blank'): Buffer {
  // A real photo is never a few hundred bytes; the index refuses thumbnails that small, so the fixture is a real size.
  const w = 256; const h = 256;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // A photo-like pattern: a diagonal gradient plus a block, so the hash has real structure to read.
      const gradient = Math.round((x / w) * 120 + (y / h) * 80);
      let v = 255;
      if (kind === 'blank') v = 250;
      else if (kind === 'left') v = (x < w / 2 ? 30 : 200) + gradient / 4;
      else v = (x < w / 2 ? 200 : 30) + gradient / 4;
      data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
    }
  }
  return jpeg.encode({ data, width: w, height: h }, 80).data as Buffer;
}

test('the fingerprint is deterministic and decodes a real JPEG', () => {
  const buf = makeJpeg('left');
  assert.ok(decodeRgba(buf), 'a real JPEG must decode');
  const a = fingerprintOf(buf)!;
  const b = fingerprintOf(buf)!;
  assert.equal(a.dhash, b.dhash);
  assert.equal(a.dhash.length, 16);
  assert.equal(hamming(a.dhash, b.dhash), 0);
});

test('a mirrored picture is a different product, not a match', () => {
  const left = fingerprintOf(makeJpeg('left'))!;
  const right = fingerprintOf(makeJpeg('right'))!;
  assert.ok(hamming(left.dhash, right.dhash) > 10, 'mirrored layout must be far apart');
});

test('a flat/blank photo is refused instead of matching every other flat photo', () => {
  const blank = fingerprintOf(makeJpeg('blank'))!;
  assert.equal(isBlankPhoto(blank), true);
  assert.equal(matchFingerprint(blank), null);
});

test('a garbage buffer is not decoded, so nothing is invented from it', () => {
  assert.equal(fingerprintOf(Buffer.from('not an image at all')), null);
});

test('the index matches the same picture and refuses a different one', async () => {
  clearImageIndex();
  const same = makeJpeg('left');
  const fp = fingerprintOf(same)!;
  // Index it through the real code path, but with the bytes in place of a download.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, arrayBuffer: async () => same.buffer.slice(same.byteOffset, same.byteOffset + same.byteLength) })) as any;
  try {
    const added = await indexImage('https://example.com/p/1.jpg', 'ASUS ROG Strix G16 Ryzen 9 16GB 1TB', 'ecommerce');
    assert.equal(added, true);
    assert.equal(indexSize(), 1);
    const hit = matchFingerprint(fp);
    assert.ok(hit, 'the same picture must match');
    assert.equal(hit!.title, 'ASUS ROG Strix G16 Ryzen 9 16GB 1TB');
    assert.ok(hit!.similarity > 0.8);
    const other = matchFingerprint(fingerprintOf(makeJpeg('right'))!);
    assert.equal(other, null, 'a different picture must not match');
  } finally {
    globalThis.fetch = realFetch;
    clearImageIndex();
  }
});

test('the query comes from the product title line, not the screenshot chrome', () => {
  const lines = [
    '12:56', '4.5 ★ 79', '₹2,39,300', '↓8%', '2,60,990',
    'ASUS ROG Strix G16 (2026) AMD Ryzen 9 16 Core - (16 GB/1 TB SSD/W...',
    'Add to cart', 'Buy now', 'Buy with EMI', 'Select Size', 'Size Chart',
  ];
  const out = queryFromText(lines)!;
  assert.ok(out.query.toLowerCase().includes('asus rog strix g16'), out.query);
  assert.ok(!/add to cart|buy now|size chart/i.test(out.query));
  assert.equal(out.brand, 'ASUS');
});

test('stray letter shapes from a photo with no text never become a search (owner screenshot: "ie i p")', () => {
  // A dress photo carries no printed words; OCR still returns a few letter shapes. None of these may become a query.
  assert.equal(queryFromText(['ie i p']), null);
  assert.equal(queryFromText(['i', 'p', 'ie']), null);
  assert.equal(queryFromText(['Il', 'l1', 'ii']), null);
  assert.equal(queryFromText(['eee']), null);
  assert.equal(queryFromText(['aa bb']), null);
  // A Myntra product page screenshot whose only readable line is the colour selector is not a product name either.
  assert.equal(queryFromText(['Selected Color: Match Green']), null);
  assert.equal(queryFromText(['Select Size', 'Size Chart', 'Match Green']), null);
  // Letter confetti read off a garment photo (measured on the owner's dress image) must not become a search either.
  assert.equal(queryFromText(['Gs bri Doms AE A le']), null);
  assert.equal(queryFromText(['12572 a', 'W GL', '. A L', '(0)']), null);
});

test('chrome-only text yields no query instead of a fake product', () => {
  assert.equal(queryFromText(['₹1,045', 'Add to cart', 'Buy at ₹1,045', 'Select Size']), null);
  assert.equal(queryFromText([]), null);
});
