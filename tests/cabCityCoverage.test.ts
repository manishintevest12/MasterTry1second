import test from 'node:test';
import assert from 'node:assert/strict';
import { withCabCityCoverage } from '../server/workers/parsers/cabCoverage';

/**
 * OWNER 12 Dec: "cab hr city pr aana chaiye".
 *
 * Measured on production before this: "cab in Patna" answered ZERO rows, and Delhi/Mumbai/Bengaluru/Jaipur/Lucknow/
 * Hyderabad answered only Bharat Taxi/Quick Ride - Uber, Ola and Rapido were absent everywhere, because they price a
 * trip and a city gives them no pickup/drop to quote. These tests pin the contract: every city ends up with the major
 * providers, no price is ever invented, the link carries the searched city, and a provider that DID quote is never
 * duplicated with a priceless card.
 */
test('a city with no rows at all still gets the major providers, with no invented price', () => {
  const rows = withCabCityCoverage({ rows: [], city: 'Patna' });
  const sellers = rows.map((r) => r.seller);
  for (const p of ['Uber', 'Ola', 'Rapido', 'InDrive']) assert.ok(sellers.includes(p), `${p} missing`);
  for (const r of rows) {
    assert.equal(r.price, null, 'no price may be invented');
    assert.equal(r.priceAvailable, false);
    assert.ok(String(r.sellerUrl).length > 0, 'every coverage row must carry a link');
  }
});

test('a provider that already answered is not duplicated', () => {
  const rows = withCabCityCoverage({
    rows: [{ seller: 'Bharat Taxi', price: 2500 }, { seller: 'Uber', price: 420 }],
    city: 'Indore',
  });
  const uber = rows.filter((r) => String(r.seller).toLowerCase().includes('uber'));
  assert.equal(uber.length, 1, 'the priced Uber row must stay alone');
  assert.equal(uber[0].price, 420);
  assert.ok(rows.some((r) => r.seller === 'Rapido'), 'missing providers are still added');
});

test('the coverage link carries the searched city, not a generic homepage', () => {
  const rows = withCabCityCoverage({ rows: [], city: 'Jaipur' });
  const ola = rows.find((r) => r.seller === 'Ola')!;
  assert.match(String(ola.sellerUrl), /jaipur/i, `Ola link must name Jaipur: ${ola.sellerUrl}`);
  const uber = rows.find((r) => r.seller === 'Uber')!;
  assert.match(String(uber.sellerUrl), /jaipur|looking/i, `Uber link: ${uber.sellerUrl}`);
});

test('no city means no rows are added (nothing is guessed)', () => {
  const rows = withCabCityCoverage({ rows: [{ seller: 'Bharat Taxi', price: 10 }], city: '' });
  assert.equal(rows.length, 1);
});

test('every coverage row says why it has no fare', () => {
  const rows = withCabCityCoverage({ rows: [], city: 'Lucknow' });
  for (const r of rows) {
    assert.ok(String(r.attributes?.price_basis || '').length > 20, 'the card must explain itself');
    assert.equal(r.attributes?.coverage, 'true');
  }
});
