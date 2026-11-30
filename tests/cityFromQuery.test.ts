import test from 'node:test';
import assert from 'node:assert/strict';
import { knownCityInText, isKnownCity } from '../server/common/cityAlias';

// OWNER 30 Nov 2026: a movie search for "Gunmaaster G9" in Indore answered with
// location.city = "Gunmaaster". The orchestrator promoted the query's first word to the city and
// threw away the city the caller sent, so every District gateway call looked for a city called
// "Gunmaaster", found no sessions, and the card shipped with no fare. These helpers are what the
// fix keys on: a place the query actually NAMES wins, otherwise the caller's city stands.

test('a film title is not a city', () => {
  assert.equal(knownCityInText('Gunmaaster G9'), '');
  assert.equal(knownCityInText('Yeh Prem Mol Liya'), '');
  assert.equal(isKnownCity('Gunmaaster'), false);
});

test('a query that names a real city keeps it', () => {
  assert.equal(knownCityInText('hotels in goa'), 'Goa');
  assert.equal(knownCityInText('cheap hotels in indore'), 'Indore');
  assert.equal(knownCityInText('navi mumbai'), 'Navi Mumbai');
  assert.equal(isKnownCity('indore'), true);
});

test('a city mentioned inside a longer query is still found', () => {
  assert.equal(knownCityInText('PVR tickets bengaluru weekend'), 'Bengaluru');
});

test('product words alone never produce a city', () => {
  assert.equal(knownCityInText('iphone 17 pro max'), '');
  assert.equal(knownCityInText(''), '');
});
