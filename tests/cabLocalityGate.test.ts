import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enforceRequestedRoute, samePlaceLocal } from '../server/search/routeGate';

/**
 * OWNER 12 Dec (two screenshots): "cab vertical mai prices hr location same aa raha hai". The app showed
 * "Rajwada Indore to Airport Indore" cards at Rs 39 / 101 / 110 while the search was
 * "Nihalpurmundi, Rau Tahsil, Indore -> Airport Indore" - the same rows at every pickup, because the route
 * gate compared city-level and every Indore locality shares its last token.
 */
const row = (pickup: string, drop: string, price: number) => ({
  title: `${pickup} to ${drop} cab`, primaryPrice: price,
  specs: { pickup, drop, route: `${pickup} to ${drop}` },
});
const rows = [row('Rajwada Indore', 'Airport Indore', 39), row('Nihalpurmundi, Rau Tahsil, Indore', 'Airport Indore', 512)];
const req = (from: string, to: string) => ({ from: { city: from }, to: { city: to } });

test('a local cab search keeps only the rows priced for ITS pickup', () => {
  const r = enforceRequestedRoute(rows, req('Nihalpurmundi, Rau Tahsil, Indore', 'Airport Indore'), { strictLocal: true });
  assert.deepEqual(r.rows.map((x: any) => x.primaryPrice), [512]);
  assert.equal(r.dropped, 1);
});

test('the same two rows answer Rajwada with its own price, not the other one', () => {
  const r = enforceRequestedRoute(rows, req('Rajwada, Indore', 'Airport Indore'), { strictLocal: true });
  assert.deepEqual(r.rows.map((x: any) => x.primaryPrice), [39]);
});

test('a pickup nobody priced returns nothing rather than another locality price', () => {
  const r = enforceRequestedRoute(rows, req('Palasia, Indore', 'Vijay Nagar, Indore'), { strictLocal: true });
  assert.equal(r.rows.length, 0);
});

test('localities in one city are not the same place, but a name inside another is', () => {
  assert.equal(samePlaceLocal('Rajwada Indore', 'Nihalpurmundi, Rau Tahsil, Indore'), false);
  assert.equal(samePlaceLocal('Airport Indore', 'Rajwada Indore'), false);
  assert.equal(samePlaceLocal('Rajwada, Indore', 'Rajwada Indore'), true);
  assert.equal(samePlaceLocal('Indore City, Indore', 'Indore'), true);
});

test('flights and bus keep the city-level rule (their price IS per city pair)', () => {
  const flights = [{ title: 'IndiGo 6E147 · Indore → Delhi', specs: { route: 'Indore → Delhi' } }];
  assert.equal(enforceRequestedRoute(flights, req('Indore', 'Delhi')).rows.length, 1);
});

test('a drop written "Airport Indore" is still the SAME city as a pickup in Indore', async () => {
  const { sameCityTrip } = await import('../server/workers/verticals/cab');
  assert.equal(sameCityTrip('Nihalpurmundi, Rau Tahsil, Indore', 'Airport Indore'), true);
  assert.equal(sameCityTrip('Rajwada, Indore', 'Airport Indore'), true);
  assert.equal(sameCityTrip('Vijay Nagar, Indore', 'Freeganj, Ujjain'), false);
});
