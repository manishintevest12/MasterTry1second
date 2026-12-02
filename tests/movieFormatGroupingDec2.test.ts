import test from 'node:test';
import assert from 'node:assert/strict';
import { movieKey, groupSameProduct } from '../server/pipeline/productGrouping';

// OWNER 2 Dec 2026: Cinepolis lists one film once per FORMAT ("YEH PREM MOL LIYA" and
// "YEH PREM MOL LIYA (2D-ATMOS)"), so the same film landed as two cards. A parenthesised group is
// dropped only when every word in it is a format/language descriptor.
test('movies: format variants of one film share a card key', () => {
  const base = movieKey('Yeh Prem Mol Liya', 'Indore');
  for (const variant of [
    'YEH PREM MOL LIYA',
    'YEH PREM MOL LIYA (2D-ATMOS)',
    'Yeh Prem Mol Liya (3D)',
    'Yeh Prem Mol Liya (Hindi)',
    'Yeh Prem Mol Liya (ENG)',
  ]) {
    assert.equal(movieKey(variant, 'Indore'), base, `${variant} must merge into one card`);
  }
});

test('movies: a real subtitle keeps its own card', () => {
  assert.notEqual(movieKey('Pushpa 2 (Part 2)', 'Indore'), movieKey('Pushpa 2', 'Indore'));
  assert.notEqual(movieKey('Avengers: Doomsday (Extended Cut)', 'Indore'), movieKey('Avengers: Doomsday', 'Indore'));
});

test('movies: one film from two sites becomes ONE card with both sellers', () => {
  const rows = [
    { id: 'a', vertical: 'movies', title: 'Yeh Prem Mol Liya', primaryPrice: 100, city: 'Indore', specs: {}, sellerQuotes: [{ sellerName: 'BookMyShow', price: 100 }] },
    { id: 'b', vertical: 'movies', title: 'YEH PREM MOL LIYA (2D-ATMOS)', primaryPrice: 92, city: 'Indore', specs: {}, sellerQuotes: [{ sellerName: 'Cinepolis India', price: 92 }] },
    { id: 'c', vertical: 'movies', title: 'PVR INOX title', primaryPrice: 99, city: 'Indore', specs: {}, sellerQuotes: [{ sellerName: 'PVR INOX', price: 99 }] },
  ];
  const grouped = groupSameProduct(rows as any);
  const film = grouped.filter((g: any) => /prem mol liya/i.test(g.title));
  assert.equal(film.length, 1, 'one card for the film, not two');
  assert.equal(film[0].sellerQuotes.length, 2);
  assert.equal(grouped.length, 2, 'the unrelated film stays its own card');
});
