import test from 'node:test';
import assert from 'node:assert/strict';
import { merchantDeepLink } from '../server/affiliate/merchantLinks';

/**
 * OWNER 10 Dec: "deeplink ni hua hai thik se ... indore location mai search krta hoon, partner site pr redirect ho kr
 * mumbai mai khulta hai ... please take reference from buyhatke.com".
 *
 * Buyhatke's own hotel link carries the city AND the stay (qid=indore&checkin=..&checkout=..), which is the rule these
 * tests pin: every live seller's exit must carry the SEARCHED city (never a partner default like Mumbai) and, where the
 * partner accepts them, the requested nights. Each URL below was fetched live on 10 Dec and answered 200 with the city
 * on the page; none is an invented query string.
 */
const H = { city: 'Indore', date: '2026-12-20', return: '2026-12-21' };
const F: any = { city: 'Indore', date: '2026-12-20', route: 'Indore to Delhi' };
const cityIn = (u: string) => /indore/i.test(u);
// Partners write the stay in their own format: ISO, DD-MM-YYYY, DD/MM/YYYY or YYYYMMDD. The rule is that BOTH nights
// are present, whichever format the seller uses.
// Yatra's SRP (hotel.yatra.com) carries DD/MM/YYYY percent-encoded as DD%2FMM%2FYYYY, so the URL is decoded before
// the stay is looked for - the nights are the same, only the transport encoding differs.
const dec = (u: string) => { try { return decodeURIComponent(u); } catch { return u; } };
const d1 = (u: string) => /(2026-12-20|20-12-2026|20\/12\/2026|20261220)/.test(dec(u));
const d2 = (u: string) => /(2026-12-21|21-12-2026|21\/12\/2026|20261221)/.test(dec(u));
const datesIn = (u: string) => d1(u) && d2(u);

const hotelSellers = ['Agoda', 'Yatra', 'OYO', 'EaseMyTrip', 'Ixigo', 'Airbnb', 'Cleartrip', 'MakeMyTrip', 'Goibibo', 'Booking.com', 'Hotels.com', 'Expedia', 'Treebo', 'Trip.com'];

for (const seller of hotelSellers) {
  test(`hotels/${seller}: the exit carries the searched city, not a partner default`, () => {
    const url = merchantDeepLink(seller, 'Hotel in Indore', 'hotels', H);
    assert.ok(url, `${seller} produced no exit at all`);
    assert.ok(cityIn(url), `${seller} exit lost the city: ${url}`);
    assert.ok(!/^https?:\/\/[^/]+\/?$/.test(url), `${seller} exit is a bare homepage: ${url}`);
  });
}

for (const seller of ['Agoda', 'Yatra', 'OYO', 'EaseMyTrip', 'Ixigo', 'Airbnb', 'Cleartrip', 'MakeMyTrip', 'Goibibo', 'Booking.com', 'Hotels.com', 'Expedia', 'Treebo', 'Trip.com']) {
  test(`hotels/${seller}: the requested nights ride along`, () => {
    const url = merchantDeepLink(seller, 'Hotel in Indore', 'hotels', H);
    assert.ok(datesIn(url), `${seller} exit lost the dates: ${url}`);
  });
}

test('flights: every seller that publishes a route page gets route + date', () => {
  const expected: Record<string, RegExp> = {
    Cleartrip: /IDR.*DEL.*2026-12-20/,
    Goibibo: /IDR-DEL-20261220/,
    Ixigo: /IDR\/DEL\/2026-12-20/,
    MakeMyTrip: /IDR-DEL-20%2F12%2F2026/,
    EaseMyTrip: /IDR.*DEL.*20%2F12%2F2026/,
    Yatra: /IDR.*DEL.*20%2F12%2F2026/,
    Agoda: /origin=IDR.*destination=DEL.*2026-12-20/,
    FlightNetwork: /IDRDEL20DEC/,
    Gotogate: /IDRDEL20DEC/,
  };
  for (const [seller, re] of Object.entries(expected)) {
    const url = merchantDeepLink(seller, 'Indore to Delhi', 'flights', F);
    assert.match(url, re, `${seller} exit lost the route/date: ${url}`);
  }
});

test('Air India has no working deep link, so it must not get an invented one', () => {
  const url = merchantDeepLink('Air India', 'Indore to Delhi', 'flights', F);
  assert.equal(url, 'https://www.airindia.com/');
});
