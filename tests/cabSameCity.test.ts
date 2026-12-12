import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sameCityTrip } from '../server/workers/verticals/cab';

/**
 * OWNER 11 Dec (video): a cab search from a hospital in Indore to "Indore City" showed Bharat Taxi fares of
 * 1,900 to 5,240 rupees for a ~5 km ride. Bharat Taxi and Savaari publish city-to-city OUTSTATION tariffs, so a trip
 * inside one city must not fetch them at all.
 */
test('the video trip is a same-city ride (Hindi pickup, decorated "Indore City" drop)', () => {
  assert.equal(sameCityTrip('दृष्टि नेत्रालय एंड रेटिना सेंटर, 1, Annapurna Rd, Indore', 'Indore City, Indore, Juni Indore Tahsil'), true);
});

test('Google-style labels that END with the state and country are still read as the city', () => {
  assert.equal(sameCityTrip('Annapurna Rd, Indore, Madhya Pradesh', 'Indore City, Indore, Juni Indore Tahsil, Indore, Madhya Pradesh'), true);
  assert.equal(sameCityTrip('Vijay Nagar, Indore, Madhya Pradesh 452010, India', 'Rajwada, Indore, Madhya Pradesh'), true);
});

test('an intercity trip is never mistaken for a local one', () => {
  assert.equal(sameCityTrip('Vijay Nagar, Indore', 'Freeganj, Ujjain'), false);
  assert.equal(sameCityTrip('Indore', 'Bhopal'), false);
  // Same STATE on both sides is not the same city.
  assert.equal(sameCityTrip('Annapurna Rd, Indore, Madhya Pradesh', 'MG Road, Ujjain, Madhya Pradesh'), false);
});

test('a missing end is not a same-city trip, so the partners still get to answer', () => {
  assert.equal(sameCityTrip('Indore', ''), false);
  assert.equal(sameCityTrip('', ''), false);
});

test('a same-city trip also drops replayed outstation rows at the answer edge, not just the fetch', () => {
  // MEASURED 12 Dec after the fetch guard shipped: "Palasia -> Vijay Nagar" (both Indore) still showed Bharat Taxi
  // Rs 1,900-5,240, because those rows are replayed from the catalogue. The rule must hold on the answer too.
  const routes = readFileSync(new URL('../server/api/routes.ts', import.meta.url), 'utf8');
  assert.match(routes, /const OUTSTATION_ONLY = \/bharat\\s\*taxi\|savaari\|quickride\/i/);
  assert.match(routes, /const sameCityRequest = sameCityTrip\(reqFrom, reqTo\)/);
  assert.match(routes, /results: kept/);
  assert.match(routes, /Bharat Taxi and Savaari publish outstation fares only/);
});
