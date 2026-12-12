import test from 'node:test';
import assert from 'node:assert/strict';
import { identifyProductFromImage, visionConfigured } from '../server/images/identifyProduct';

/**
 * OWNER 12 Dec: "home page pr ... image upload kr ke v product ko dhoonde. aur ask try1second ai ke andar v image upload
 * kr ke dhoonde".
 *
 * The photo is read into search words and those words go through the live metasearch; nothing is guessed. These tests
 * pin the honest edges of that contract (no network is used: every case here is decided before any provider call).
 */
// A realistic payload size (the guard refuses empty/truncated bodies); the bytes are never decoded here - every
// provider call in this file is mocked, so the test is about OUR contract, not about image decoding.
const PNG_1PX = `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==${'A'.repeat(400)}`;

test('a non-image payload is refused as bad_image', async () => {
  const r = await identifyProductFromImage('data:text/plain;base64,aGVsbG8=', 'text/plain');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad_image');
});

test('an empty payload is refused instead of being sent to a provider', async () => {
  const r = await identifyProductFromImage('', 'image/jpeg');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad_image');
});

test('with no vision key the answer says so, and never invents a product', async () => {
  const saved = { g: process.env.GEMINI_API_KEY, o: process.env.OPENAI_API_KEY };
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    assert.equal(visionConfigured(), false);
    const r = await identifyProductFromImage(PNG_1PX, 'image/png');
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'vision_unconfigured');
    assert.ok(!r.query, 'no query may be invented without a provider');
  } finally {
    if (saved.g !== undefined) process.env.GEMINI_API_KEY = saved.g;
    if (saved.o !== undefined) process.env.OPENAI_API_KEY = saved.o;
  }
});

test('a provider that answers with no product is reported as no_match, not as a product', async () => {
  const saved = { g: process.env.GEMINI_API_KEY, o: process.env.OPENAI_API_KEY };
  process.env.GEMINI_API_KEY = 'test-key';
  delete process.env.OPENAI_API_KEY;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: '{"query":"","confidence":0}' }] } }] }),
  })) as any;
  try {
    const r = await identifyProductFromImage(PNG_1PX, 'image/png');
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'no_match');
    assert.equal(r.provider, 'gemini');
  } finally {
    globalThis.fetch = realFetch;
    if (saved.g === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.g;
    if (saved.o !== undefined) process.env.OPENAI_API_KEY = saved.o;
  }
});

test('a real identification becomes a search-ready query with a known vertical', async () => {
  const saved = { g: process.env.GEMINI_API_KEY, o: process.env.OPENAI_API_KEY };
  process.env.GEMINI_API_KEY = 'test-key';
  delete process.env.OPENAI_API_KEY;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: '{"query":"ASUS ROG Strix G16 Ryzen 9 16GB 1TB","brand":"ASUS","model":"ROG Strix G16","vertical":"ecommerce","attributes":{"capacity":"1TB"},"confidence":0.86}',
          }],
        },
      }],
    }),
  })) as any;
  try {
    const r = await identifyProductFromImage(PNG_1PX, 'image/png');
    assert.equal(r.ok, true);
    assert.equal(r.query, 'ASUS ROG Strix G16 Ryzen 9 16GB 1TB');
    assert.equal(r.vertical, 'ecommerce');
    assert.equal(r.brand, 'ASUS');
    assert.equal(r.confidence, 0.86);
  } finally {
    globalThis.fetch = realFetch;
    if (saved.g === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.g;
    if (saved.o !== undefined) process.env.OPENAI_API_KEY = saved.o;
  }
});

test('an unknown vertical from the model is normalised to ecommerce', async () => {
  const saved = { g: process.env.GEMINI_API_KEY, o: process.env.OPENAI_API_KEY };
  process.env.GEMINI_API_KEY = 'test-key';
  delete process.env.OPENAI_API_KEY;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: '{"query":"green midi dress","vertical":"fashion"}' }] } }] }),
  })) as any;
  try {
    const r = await identifyProductFromImage(PNG_1PX, 'image/png');
    assert.equal(r.ok, true);
    assert.equal(r.vertical, 'ecommerce');
  } finally {
    globalThis.fetch = realFetch;
    if (saved.g === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.g;
    if (saved.o !== undefined) process.env.OPENAI_API_KEY = saved.o;
  }
});
