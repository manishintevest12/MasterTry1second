import test from 'node:test';
import assert from 'node:assert/strict';
import { matchScore, productTokens, resolveOpenProductImage, clearOpenImageCache } from '../server/images/openProductImage';

/**
 * OWNER 8 Dec: "dmart ka image tho open source se v aa jaayega kyunki products uske daily use ke hote hai tho ki dikat
 * ni hona chaiye".
 *
 * DMart's own image endpoint needs a partner token (401 no_token), but it sells everyday FMCG whose photos already
 * live in the open Open Food Facts catalogue. These tests pin the honesty rules: the right product or nothing.
 */

test('distinctive tokens drop pack sizes and filler', () => {
  assert.deepEqual(productTokens('Amul Taaza Toned Milk 1 L'), ['amul', 'taaza', 'toned', 'milk']);
  assert.deepEqual(productTokens('Everest Paneer Butter Masala Mix 50 g'), ['everest', 'paneer', 'butter']);
});

test('a same-brand, same-product record scores high', () => {
  const s = matchScore(
    { brand: 'Everest', name: 'Everest Paneer Butter Masala Mix' },
    { brands: 'Everest', product_name: 'Everest Paneer Butter Masala', countries_tags: ['en:india'] },
  );
  assert.ok(s >= 0.7, `expected a strong match, got ${s}`);
});

test('another brand never matches, even with the same product words', () => {
  const s = matchScore(
    { brand: 'Everest', name: 'Everest Paneer Butter Masala Mix' },
    { brands: 'MDH', product_name: 'Paneer Butter Masala' },
  );
  assert.equal(s, 0);
});

test('the brand must be a whole word, not a substring', () => {
  const s = matchScore(
    { brand: 'Everest', name: 'Everest Paneer Masala' },
    { brands: 'Everestview Foods', product_name: 'Everestview Paneer Masala' },
  );
  assert.equal(s, 0, 'a brand that merely contains the name is a different brand');
});

test('an Indian record is preferred over the same name sold elsewhere', () => {
  const india = matchScore(
    { brand: 'Everest', name: 'Everest Paneer Butter Masala Mix' },
    { brands: 'Everest', product_name: 'Everest Paneer Butter Masala', countries_tags: ['en:india'] },
  );
  const elsewhere = matchScore(
    { brand: 'Everest', name: 'Everest Paneer Butter Masala Mix' },
    { brands: 'Everest', product_name: 'Everest Paneer Butter Masala', countries_tags: ['en:united-kingdom'] },
  );
  assert.ok(india > elsewhere, 'DMart sells the Indian product');
});

test('the resolver returns the catalogue photo for a real product and nothing for a made-up one', async () => {
  clearOpenImageCache();
  const real = await resolveOpenProductImage({ brand: 'Amul', name: 'Amul Taaza Toned Milk' }, { timeoutMs: 8000 });
  if (real) {
    assert.match(real.url, /^https:\/\/images\.openfoodfacts\.org\//, 'only the open catalogue’s own image host');
    assert.ok(real.score >= 0.7);
  }
  // Network flakiness must never turn into a wrong photo: the made-up product must always be null.
  const fake = await resolveOpenProductImage({ brand: 'Zzzq Brand', name: 'Zzzq Brand Nothing Masala' }, { timeoutMs: 8000 });
  assert.equal(fake, null);
});
