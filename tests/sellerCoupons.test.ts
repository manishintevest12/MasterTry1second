import test from 'node:test';
import assert from 'node:assert/strict';
import { grabonSellerFor, discountValue, bestCouponOf, COUPON_SELLERS, type SellerCoupon } from '../server/marketing/sellerCoupons';
import { realCouponCode, isSellerOffer } from '../server/workers/parsers/grabon';

/**
 * OWNER 9 Dec: "hr vertical mai jitne v sites hai unke coupon, offers real time pr aane chaiye kyunki redirection ke
 * samay wo best coupon dikhta hai tho user aur khus hota hai".
 *
 * These tests pin the two things that make that trustworthy: every seller in every vertical resolves to a real
 * merchant page, and the "best coupon" is one the shopper can actually paste.
 */

test('every vertical we sell has sellers mapped to a coupon page', () => {
  const verticals = new Set(COUPON_SELLERS.map((s) => s.vertical));
  for (const v of ['ecommerce', 'grocery', 'food', 'hotels', 'flights', 'bus', 'cab', 'movies', 'creditcards', 'loans', 'insurance', 'giftcards']) {
    assert.ok(verticals.has(v), `${v} has no seller mapped`);
  }
});

test('a seller name resolves to its merchant page, including the messy forms', () => {
  assert.equal(grabonSellerFor('MakeMyTrip')?.slug, 'makemytrip');
  assert.equal(grabonSellerFor('mmt')?.slug, 'makemytrip');
  assert.equal(grabonSellerFor('Booking.com')?.slug, 'booking');
  assert.equal(grabonSellerFor('Booking.com B.V.')?.slug, 'booking');
  assert.equal(grabonSellerFor("Domino's Pizza")?.slug, 'dominos');
  assert.equal(grabonSellerFor('Swiggy Instamart')?.slug, 'swiggy-instamart');
  assert.equal(grabonSellerFor('Some Unlisted Shop'), null, 'an unknown merchant is never guessed');
  assert.equal(grabonSellerFor(''), null);
});

test('a coupon code must be pasteable; button captions are rejected', () => {
  assert.equal(realCouponCode('MYNTRA300'), 'MYNTRA300');
  assert.equal(realCouponCode('GRAB500'), 'GRAB500');
  assert.equal(realCouponCode('EXTRA-20'), 'EXTRA-20');
  assert.equal(realCouponCode('Deals Unlocked'), null, 'a caption with spaces is not a code');
  assert.equal(realCouponCode('Enjoy the Deal!'), null);
  assert.equal(realCouponCode('DEAL ACTIVATED'), null, 'the button label is not a code');
  assert.equal(realCouponCode('Price Reduced!'), null);
});

test("GrabOn's own advertising is not a seller offer", () => {
  assert.equal(isSellerOffer('Instant Savings Await on GrabOn Telegram Channel'), false);
  assert.equal(isSellerOffer('Steal Deals First – Join GrabOn Telegram Channel'), false);
  assert.equal(isSellerOffer('Flat 50% OFF On Dineout'), true);
});

test('discount parsing reads the figure the page states, and invents none', () => {
  assert.deepEqual(discountValue('Up To 80% OFF'), { pct: 80, flat: 0 });
  assert.deepEqual(discountValue('Up To Rs.500 OFF'), { pct: 0, flat: 500 });
  assert.deepEqual(discountValue('Flat ₹1,500 OFF'), { pct: 0, flat: 1500 });
  assert.deepEqual(discountValue('Deal of the Day'), { pct: 0, flat: 0 });
});

const c = (over: Partial<SellerCoupon>): SellerCoupon => ({
  seller_key: 'x', seller_name: 'X', vertical: 'ecommerce', title: 't', code: null,
  discount_text: null, valid_till: null, offer_type: null, dest_url: 'u', source: 'grabon', ...over,
});

test('a pasteable code beats a bigger headline with no code', () => {
  const best = bestCouponOf([
    c({ title: 'Up To 90% OFF Electronics', discount_text: 'Up To 90% OFF', code: null }),
    c({ title: 'Extra 10% OFF with code', discount_text: 'Extra 10% OFF', code: 'SAVE10' }),
  ]);
  assert.equal(best?.code, 'SAVE10');
});

test('among code-bearing coupons the bigger stated discount wins, ties keep page order', () => {
  const best = bestCouponOf([
    c({ title: 'A', discount_text: '10% OFF', code: 'AAA111' }),
    c({ title: 'B', discount_text: '40% OFF', code: 'BBB222' }),
  ]);
  assert.equal(best?.code, 'BBB222');
  const tie = bestCouponOf([c({ title: 'first', code: 'ONE1' }), c({ title: 'second', code: 'TWO2' })]);
  assert.equal(tie?.code, 'ONE1');
});

test('no coupons means no coupon, never a placeholder', () => {
  assert.equal(bestCouponOf([]), null);
});
