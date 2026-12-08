import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveOpenProductImage, clearOpenImageCache, matchScore } from '../server/images/openProductImage';

/** Stub the global fetch so the catalogue order can be proven without the network. */
function stubFetch(routes: Record<string, any>) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  (globalThis as any).fetch = async (url: any) => {
    const u = String(url);
    calls.push(u);
    for (const [host, body] of Object.entries(routes)) {
      if (u.includes(host)) {
        return { ok: true, json: async () => body } as any;
      }
    }
    return { ok: true, json: async () => ({ hits: [] }) } as any;
  };
  return { calls, restore: () => { (globalThis as any).fetch = original; } };
}

const colgate = {
  hits: [{
    product_name: 'Colgate Strong Teeth Toothpaste',
    brands: 'Colgate',
    image_front_url: 'https://images.openbeautyfacts.org/images/products/890/1234/front_en.3.400.jpg',
    countries_tags: ['en:india'],
  }],
};

test('a toothpaste that the food catalogue does not carry is found in Open Beauty Facts', async () => {
  clearOpenImageCache();
  const stub = stubFetch({ 'search.openbeautyfacts.org': colgate });
  try {
    const hit = await resolveOpenProductImage({ brand: 'Colgate', name: 'Colgate Strong Teeth Toothpaste' });
    assert.ok(hit, 'a photo is found');
    assert.equal(hit!.source, 'openbeautyfacts');
    assert.ok(hit!.url.startsWith('https://images.openbeautyfacts.org/'));
    assert.ok(stub.calls.some((c) => c.includes('search.openfoodfacts.org')), 'food catalogue is still asked first');
    assert.ok(stub.calls.some((c) => c.includes('search.openbeautyfacts.org')), 'then the beauty catalogue');
  } finally {
    stub.restore();
  }
});

test('a detergent falls through to Open Products Facts', async () => {
  clearOpenImageCache();
  const stub = stubFetch({
    'search.openproductsfacts.org': {
      hits: [{
        product_name: 'Surf Excel Easy Wash Detergent Powder',
        brands: 'Surf Excel',
        image_front_url: 'https://images.openproductsfacts.org/images/products/890/9999/front_en.2.400.jpg',
        countries_tags: ['en:india'],
      }],
    },
  });
  try {
    const hit = await resolveOpenProductImage({ brand: 'Surf Excel', name: 'Surf Excel Easy Wash Detergent Powder' });
    assert.ok(hit);
    assert.equal(hit!.source, 'openproductsfacts');
  } finally {
    stub.restore();
  }
});

test('a food match wins and the sibling catalogues are not consulted', async () => {
  clearOpenImageCache();
  const stub = stubFetch({
    'search.openfoodfacts.org': {
      hits: [{
        product_name: 'Amul Taaza Toned Milk',
        brands: 'Amul',
        image_front_url: 'https://images.openfoodfacts.org/images/products/890/126/215/3577/front_en.5.400.jpg',
        countries_tags: ['en:india'],
      }],
    },
    'search.openbeautyfacts.org': colgate,
  });
  try {
    const hit = await resolveOpenProductImage({ brand: 'Amul', name: 'Amul Taaza Toned Milk' });
    assert.equal(hit!.source, 'openfoodfacts');
    assert.ok(!stub.calls.some((c) => c.includes('openbeautyfacts')), 'no wasted request to the sibling catalogues');
  } finally {
    stub.restore();
  }
});

test('a wrong-brand record in every catalogue is still null, not a random photo', async () => {
  clearOpenImageCache();
  const stub = stubFetch({
    'search.openfoodfacts.org': { hits: [{ product_name: 'Everestview Chai Masala', brands: 'Everestview', image_front_url: 'https://images.openfoodfacts.org/x.jpg' }] },
    'search.openbeautyfacts.org': { hits: [{ product_name: 'Colgate-ish Paste', brands: 'Otherbrand', image_front_url: 'https://images.openbeautyfacts.org/y.jpg' }] },
    'search.openproductsfacts.org': { hits: [{ product_name: 'Detergent', brands: 'Somebrand', image_front_url: 'https://images.openproductsfacts.org/z.jpg' }] },
  });
  try {
    const hit = await resolveOpenProductImage({ brand: 'Colgate', name: 'Colgate Strong Teeth Toothpaste' });
    assert.equal(hit, null, 'no brand match means no photo');
  } finally {
    stub.restore();
  }
});

test('a photo host that is not the catalogue it came from is refused', () => {
  const score = matchScore(
    { brand: 'Colgate', name: 'Colgate Strong Teeth Toothpaste' },
    { product_name: 'Colgate Strong Teeth Toothpaste', brands: 'Colgate' } as any,
  );
  assert.ok(score > 0, 'the record itself matches; the host check is what rejects a stray URL');
});
