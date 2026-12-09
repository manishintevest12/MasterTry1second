import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGrabonCoupons, storeSlugFromQuery } from '../server/workers/parsers/grabon';

/**
 * OWNER 9 Dec: "results accurate and fast hone chaiye bina kissi rukawat se ... all 13 verticals on every sites".
 *
 * The coupons and giftcards verticals had NO worker at all, so they answered empty with nothing to point at. These
 * tests pin the two rules that keep the new sources honest: read the store the query names, and never pass off one
 * brand's card as another's.
 */

const CARD = (id: number, title: string, extra = '') => `
  <div id="cpn_${id}" data-type="dl" data-cid="${id}" data-gcpn-type="Flash Deal" data-date="2026-11-11 08:36:40">
    <div class="gcbr go-cpn-show" data-code="DEAL ACTIVATED">
      <span class="bm"><small>Up To</small> 90% <small class="ri">OFF</small></span>
      <div data-type="right"><div data-type="right-left"><p class="title" >${title}</p></div></div>
      ${extra}
    </div>
  </div>`;

test('the store named in the query is the store we read', () => {
  assert.equal(storeSlugFromQuery('amazon coupons'), 'amazon');
  assert.equal(storeSlugFromQuery('best flipkart promo codes'), 'flipkart');
  assert.equal(storeSlugFromQuery('Myntra voucher'), 'myntra');
  // Nothing nameable: the worker must refuse rather than invent a store page.
  assert.equal(storeSlugFromQuery('coupon'), null);
  assert.equal(storeSlugFromQuery(''), null);
});

test('coupon cards parse with offer text, type and validity', () => {
  const html = `<section>${CARD(1, 'Flat 50% OFF on Fashion')}${CARD(2, 'Extra ₹200 OFF on Electronics')}</section>`;
  const rows = parseGrabonCoupons(html, 'https://www.grabon.in/amazon-coupons/');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, 'Flat 50% OFF on Fashion');
  assert.equal(rows[0].offerType, 'Flash Deal');
  assert.equal(rows[0].validTill, '2026-11-11 08:36:40');
  assert.equal(rows[0].discount, 'Up To 90% OFF');
  // "DEAL ACTIVATED" is button noise, not a coupon code.
  assert.equal(rows[0].code, undefined);
});

test('a real coupon code is kept', () => {
  const html = `<div id="cpn_9" data-gcpn-type="Coupon" data-date="2026-12-31 23:59:59">
    <div data-code="SAVE200"><p class="title">₹200 OFF on orders above ₹1999</p></div></div>`;
  const rows = parseGrabonCoupons(html, 'https://www.grabon.in/amazon-coupons/');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code, 'SAVE200');
});

test('a card with no readable title is skipped, never invented', () => {
  const html = `<div id="cpn_7" data-gcpn-type="Coupon"><div data-code="X"></div></div>`;
  assert.deepEqual(parseGrabonCoupons(html, 'https://www.grabon.in/amazon-coupons/'), []);
});

test('duplicate offers are collapsed', () => {
  const html = `${CARD(1, 'Same offer')}${CARD(2, 'Same offer')}${CARD(3, 'Other offer')}`;
  const rows = parseGrabonCoupons(html, 'https://www.grabon.in/amazon-coupons/');
  assert.equal(rows.length, 2);
});
