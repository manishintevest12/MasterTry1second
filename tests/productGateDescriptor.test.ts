/**
 * Production log (4 Dec): "Withheld off-product e-commerce rows" for 'Amul Moti Toned Milk | 90 Days Shelf life'
 * dropped 2 and kept 0 — both rows were the real product, withheld because the query's "90" (a shelf life) was
 * read as a model number. A descriptor after "|" is context, not identity.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { gateFeedProductRows, productQueryText } from '../server/search/productMatchGate';

const price = () => 100;

test('product gate: a descriptor after "|" is not part of the product name', () => {
  assert.equal(productQueryText('Amul Moti Toned Milk | 90 Days Shelf life'), 'Amul Moti Toned Milk');
  assert.equal(productQueryText('iPhone 18'), 'iPhone 18');
  assert.equal(productQueryText('Lava Bold N2 Lite (Kolar Gold, 3 GB RAM, 64 GB Storage) | 6.5" display'),
    'Lava Bold N2 Lite (Kolar Gold, 3 GB RAM, 64 GB Storage)');
});

test('product gate: the logged milk query keeps its real packs instead of answering empty', () => {
  const rows = [
    { title: 'Amul Moti Homogenised Toned Milk 450 ml (ESL pouch)' },
    { title: 'Amul Moti Toned Milk 450 ml (Pouch)' },
  ];
  const gated = gateFeedProductRows(rows, 'Amul Moti Toned Milk | 90 Days Shelf life', price);
  assert.equal(gated.kept.length, 2, `kept ${gated.kept.length} of ${rows.length}`);
  assert.equal(gated.dropped.length, 0);
});

test('product gate: a shelf life or warranty number never demands a match in the title', () => {
  const rows = [{ title: 'Boat Rockerz 450 Bluetooth Headphone' }];
  const gated = gateFeedProductRows(rows, 'Boat Rockerz 450 | 12 months warranty', price);
  assert.equal(gated.kept.length, 1);
});

test('product gate: real model numbers are still enforced', () => {
  const rows = [{ title: 'Apple iPhone 17 Pro Max 256 GB' }, { title: 'Apple iPhone 18 256 GB' }];
  const gated = gateFeedProductRows(rows, 'iphone 18', price);
  assert.equal(gated.kept.length, 1);
  assert.match(String(gated.kept[0].title), /iPhone 18/);
});

test('product gate: accessories are still withheld', () => {
  const rows = [{ title: 'Back Cover for iPhone 18 (Silicone)' }, { title: 'Apple iPhone 18 128 GB' }];
  const gated = gateFeedProductRows(rows, 'iPhone 18', price);
  assert.equal(gated.kept.length, 1);
  assert.match(String(gated.kept[0].title), /Apple iPhone 18/);
});
