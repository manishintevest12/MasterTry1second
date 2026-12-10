import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDeliveryArea } from '../server/affiliate/merchantLinks';

const area = { lat: 22.7196, lng: 75.8577, pincode: '452001' };

test('a quick-commerce exit carries the shopper’s delivery point', () => {
  const instamart = withDeliveryArea('https://www.swiggy.com/instamart/search?query=Amul%20Milk', area);
  assert.match(instamart, /lat=22\.7196/);
  assert.match(instamart, /lng=75\.8577/);
  assert.match(instamart, /pincode=452001/);
  assert.match(instamart, /query=Amul/);
});

test('Blinkit and Zepto get the same area, Swiggy food keeps its Indore page', () => {
  const blinkit = withDeliveryArea('https://blinkit.com/s/?q=Amul%20Milk', area);
  assert.match(blinkit, /lat=22\.7196/);
  const zepto = withDeliveryArea('https://www.zepto.com/search?query=Amul%20Milk', area);
  assert.match(zepto, /lat=22\.7196/);
  const swiggyFood = withDeliveryArea('https://www.swiggy.com/city/indore/la-pinoz-pizza', area);
  assert.match(swiggyFood, /city\/indore/);
  assert.match(swiggyFood, /lat=22\.7196/);
});

test('a marketplace product page is left exactly as it is', () => {
  const jiomart = 'https://www.jiomart.com/p/amul-milk-123';
  assert.equal(withDeliveryArea(jiomart, area), jiomart);
  const agoda = 'https://www.agoda.com/search?q=Indore';
  assert.equal(withDeliveryArea(agoda, area), agoda);
});

test('an existing lat/lng on the URL is never overwritten', () => {
  const url = withDeliveryArea('https://blinkit.com/s/?q=milk&lat=19.07&lng=72.87', area);
  assert.match(url, /lat=19\.07/);
  assert.doesNotMatch(url, /lat=22\.7196/);
});

test('no usable point means no change at all', () => {
  const url = 'https://blinkit.com/s/?q=milk';
  assert.equal(withDeliveryArea(url, { pincode: 'abc' }), url);
  assert.equal(withDeliveryArea(url, undefined), url);
});

test('a bus seller with a bare homepage exit is re-minted for the route', async () => {
  const { merchantDeepLink, _resetDeepLinkMemo } = await import('../server/affiliate/merchantLinks');
  _resetDeepLinkMemo();
  const url = merchantDeepLink('AbhiBus', 'Indore to Bhopal', 'bus', { route: 'Indore to Bhopal', date: '2026-12-11' });
  assert.ok(url);
  assert.match(url, /indore/i);
  assert.match(url, /bhopal/i);
});

test('bus and cab sellers land on their own route page', async () => {
  const { merchantDeepLink, _resetDeepLinkMemo } = await import('../server/affiliate/merchantLinks');
  _resetDeepLinkMemo();
  const ctx = { route: 'Indore to Ujjain', date: '2026-12-21' };
  for (const [seller, vertical] of [['AbhiBus', 'bus'], ['MakeMyTrip', 'bus'], ['ZingBus', 'bus'], ['Bharat Taxi', 'cab'], ['Savaari', 'cab']] as const) {
    const url = merchantDeepLink(seller, 'Indore to Ujjain', vertical, ctx);
    assert.match(url, /indore/i, `${seller}: ${url}`);
    assert.match(url, /ujjain/i, `${seller}: ${url}`);
  }
});
