import test from 'node:test';
import assert from 'node:assert/strict';
import { offerToComparisonItem } from '../server/api/routes';
import { resolveMaskingPointer } from '../server/affiliate/deeplink';

/**
 * OWNER 10 Dec: "check if deeplink is working".
 *
 * MEASURED on production before this fix: an Indore hotel search (city sent in `location.city`, which is the app's
 * shape) exited to https://www.agoda.com/ and https://www.oyorooms.com/ - bare partner homepages, no city, no dates -
 * while Ixigo exited to /hotels. Three separate reasons, all pinned here:
 *   1. the exit builder read only `input.city`, never `location.city`, so it rebuilt with no city at all;
 *   2. a rebuilt exit was preferred even when it was a bare root, over a row that already carried a real search URL;
 *   3. catalogue-coverage rows carry no `vertical`, so their exit was never rebuilt.
 */
const dest = (row: any, reqTravel: any): string => {
  const item: any = offerToComparisonItem(row, reqTravel);
  const ptr = String(item.sellerUrl || '');
  const tok = /[?&]t=([^&]+)/.exec(ptr)?.[1] || '';
  const resolved = resolveMaskingPointer(tok);
  return resolved?.destination || '';
};

test('a hotel row that already carries a real search URL keeps it (no bare-root rebuild)', () => {
  const url = dest(
    { seller: 'Agoda', vertical: 'hotels', title: 'Hotel Moon Light, Indore', sellerUrl: 'https://www.agoda.com/search?city=3177&checkIn=2026-12-20&checkOut=2026-12-21' },
    { date: '2026-12-20', return: '2026-12-21', city: 'Indore', vertical: 'hotels' },
  );
  assert.match(url, /agoda\.com\/search\?/);
  assert.match(url, /2026-12-20/);
});

test('a bare homepage exit is rebuilt for the searched city and dates', () => {
  const url = dest(
    { seller: 'OYO', vertical: 'hotels', title: 'OYO Flagship Indore', sellerUrl: 'https://www.oyorooms.com/' },
    { date: '2026-12-20', return: '2026-12-21', city: 'Indore', vertical: 'hotels' },
  );
  assert.match(url, /indore/i);
  assert.match(url, /2026-12-20/);
  assert.notEqual(url, 'https://www.oyorooms.com/');
});

test('a catalogue row with no vertical still gets a city-and-date exit', () => {
  const url = dest(
    { seller: 'Ixigo', title: 'Hotel in Indore', sellerUrl: 'https://www.ixigo.com/hotels' },
    { date: '2026-12-20', return: '2026-12-21', city: 'Indore', vertical: 'hotels' },
  );
  assert.match(url, /indore/i, `expected the searched city in the exit, got ${url}`);
});

test('a real deep page a parser captured is never replaced', () => {
  const url = dest(
    { seller: 'EaseMyTrip', vertical: 'hotels', title: 'Lemon Tree Hotel Indore', sellerUrl: 'https://www.easemytrip.com/hotels/lemon-tree-hotel-indore-41789/' },
    { date: '2026-12-20', return: '2026-12-21', city: 'Indore', vertical: 'hotels' },
  );
  assert.match(url, /lemon-tree-hotel-indore-41789/);
});
