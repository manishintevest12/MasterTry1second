import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merchantDeepLink, _resetDeepLinkMemo } from '../server/affiliate/merchantLinks';

const indore = { city: 'Indore', date: '2026-12-20', return: '2026-12-22' };

test('every hotel seller gets the SEARCHED city, never a default city', () => {
  _resetDeepLinkMemo();
  const sellers = [
    'Agoda', 'OYO', 'EaseMyTrip', 'Ixigo', 'Yatra', 'Cleartrip',
    'Booking.com', 'MakeMyTrip', 'Goibibo', 'Hotels.com', 'Expedia', 'Airbnb', 'Trivago',
  ];
  for (const seller of sellers) {
    const url = merchantDeepLink(seller, 'Hotel Aventus Suites Indore', 'hotels', indore);
    assert.ok(url, `${seller} must produce a link`);
    assert.match(url, /indore/i, `${seller} must carry the searched city: ${url}`);
    assert.doesNotMatch(url, /mumbai/i, `${seller} must not fall back to Mumbai: ${url}`);
    assert.doesNotMatch(url, /google\.com/, `${seller} must not be a web search: ${url}`);
  }
});

test('the requested nights are carried, not a hardcoded one night', () => {
  _resetDeepLinkMemo();
  const agoda = merchantDeepLink('Agoda', 'Hotel Indore', 'hotels', indore);
  assert.match(agoda, /checkIn=2026-12-20/);
  assert.match(agoda, /checkOut=2026-12-22/);
  const booking = merchantDeepLink('Booking.com', 'Hotel Indore', 'hotels', indore);
  assert.match(booking, /checkin=2026-12-20/);
  assert.match(booking, /checkout=2026-12-22/);
});

test('a single night search still produces a valid checkout date', () => {
  _resetDeepLinkMemo();
  const url = merchantDeepLink('Goibibo', 'Hotel Indore', 'hotels', { city: 'Indore', date: '2026-12-20' });
  assert.match(url, /checkin=20261220/);
  assert.match(url, /checkout=20261221/);
});

test('a locality qualifier never reaches the seller path', () => {
  _resetDeepLinkMemo();
  // The app's location chip reads "Juni Indore Tahsil"; the exit must still be the city page.
  const url = merchantDeepLink('OYO', 'Hotel Indore', 'hotels', { city: 'Juni Indore Tahsil', date: '2026-12-20' });
  assert.match(url, /hotels-in-indore/);
  assert.doesNotMatch(url, /tahsil/);
});

test('a flight row gets the exact route and date on every OTA that has a search route', () => {
  _resetDeepLinkMemo();
  const ctx = { route: 'Indore to New Delhi', date: '2026-12-20' };
  for (const seller of ['MakeMyTrip', 'Goibibo', 'EaseMyTrip', 'Ixigo', 'Cleartrip', 'Yatra', 'Kiwi.com']) {
    const url = merchantDeepLink(seller, 'Indore to New Delhi', 'flights', ctx);
    assert.ok(url, `${seller} must produce a link`);
    assert.match(url, /IDR|idr/, `${seller} must carry the origin: ${url}`);
    assert.match(url, /DEL|del/), `${seller} must carry the destination: ${url}`;
  }
});
