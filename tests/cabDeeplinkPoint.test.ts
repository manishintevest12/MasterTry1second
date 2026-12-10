import test from 'node:test';
import assert from 'node:assert/strict';
import { merchantDeepLink } from '../server/affiliate/merchantLinks';

/**
 * OWNER 10 Dec: "deeplink jaise buyhatke mai hota hai waisa hi chaiye hr vertical pr".
 *
 * A cab row used to exit to a bare entry page even when the request carried the shopper's own map pin. Both partners
 * take a pickup coordinate in the URL (LIVE-VERIFIED 10 Dec, HTTP 200, city named on the page), so the exit now opens
 * on the user's point. Without a point nothing is invented and the entry page stays.
 */
test('Uber exits on the shopper pickup point when the request carried one', () => {
  const u = merchantDeepLink('Uber', 'cab', 'cab', { city: 'Indore', lat: 22.7196, lng: 75.8577 });
  assert.match(u, /^https:\/\/m\.uber\.com\/looking\?/);
  assert.match(u, /pickup(%5B|\[)latitude(%5D|\])=22\.7196/);
  assert.match(u, /pickup(%5B|\[)longitude(%5D|\])=75\.8577/);
  assert.match(u, /Indore/);
});

test('Ola exits on the shopper pickup point when the request carried one', () => {
  const u = merchantDeepLink('Ola', 'cab', 'cab', { city: 'Indore', lat: 22.7196, lng: 75.8577 });
  assert.match(u, /^https:\/\/book\.olacabs\.com\/\?/);
  assert.match(u, /lat=22\.7196/);
  assert.match(u, /lng=75\.8577/);
  assert.match(u, /pickup_name=Indore/);
});

test('without a point the cab entry page stays, and the memo does not leak a previous point', () => {
  merchantDeepLink('Uber', 'cab', 'cab', { city: 'Indore', lat: 22.7196, lng: 75.8577 });
  const plain = merchantDeepLink('Uber', 'cab', 'cab', { city: 'Indore' });
  assert.equal(plain, 'https://m.uber.com/looking');
  const olaPlain = merchantDeepLink('Ola', 'cab', 'cab', { city: 'Indore' });
  assert.equal(olaPlain, 'https://book.olacabs.com/');
});

test('an impossible coordinate is not written into a link', () => {
  const u = merchantDeepLink('Uber', 'cab', 'cab', { city: 'Indore', lat: 999, lng: 75.8577 });
  assert.equal(u, 'https://m.uber.com/looking');
});
