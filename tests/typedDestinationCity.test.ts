import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { merchantDeepLink, _resetDeepLinkMemo } from '../server/affiliate/merchantLinks';
import { yatraSrpUrl } from '../server/workers/parsers/yatraHotels';

// The handler's helper is module-private, so the contract is pinned on the source and on the builders it feeds.
const routes = readFileSync(new URL('../server/api/routes.ts', import.meta.url), 'utf8');

test('/scrape/live lets a hotel destination replace the profile city (searched New Delhi, OYO opened Indore)', () => {
  assert.match(routes, /city: typedDestinationCity\(normalizeVerticalId\(src\.vertical\), src\.query, src\.city \?\? place\.city\)/);
});

test('flights, bus and cab keep the client city, because their query names TWO places', () => {
  const fn = routes.match(/function typedDestinationCity[\s\S]*?\n}\n/)![0];
  assert.match(fn, /v !== 'hotels' && v !== 'hotel'\) return own/);
  assert.match(fn, /\\bto\\b\|→\|->/);
});

test('a New Delhi hotel search now yields New Delhi exits on every seller, not the shopper city', () => {
  _resetDeepLinkMemo();
  for (const seller of ['OYO', 'EaseMyTrip', 'Agoda', 'Ixigo', 'Airbnb', 'Goibibo', 'Cleartrip']) {
    const url = merchantDeepLink(seller, 'Hotel Paharganj', 'hotels', { city: 'New Delhi', date: '2026-12-12', return: '2026-12-13' });
    assert.match(url, /new[-_ %20]*delhi/i, `${seller}: ${url}`);
    assert.doesNotMatch(url, /indore/i, `${seller}: ${url}`);
  }
});

test('Yatra: the exit and the stored row open the SAME hotel.yatra.com search, never the SEO page that shows "fine tuning"', () => {
  _resetDeepLinkMemo();
  const exit = merchantDeepLink('Yatra', 'Hotel Paharganj', 'hotels', { city: 'New Delhi', date: '2026-12-12', return: '2026-12-13' });
  assert.equal(exit, yatraSrpUrl('New Delhi', '2026-12-12', '2026-12-13'));
  assert.doesNotMatch(exit, /www\.yatra\.com\/hotels\/hotels-in-/);
  assert.doesNotMatch(exit, /city\.code=|state\.code=/);
});
