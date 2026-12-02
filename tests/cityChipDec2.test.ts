import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalCity, isKnownCity } from '../server/common/cityAlias';

// Owner 2 Dec 2026: the app's location chip showed the GPS place ("Tillore Khurd", "Juni Indore
// Tahsil") instead of the city, so every search was also sent with a village name.
test('an address that names its city resolves to that city', () => {
  for (const raw of ['Juni Indore Tahsil', 'Indore Tahsil', 'Indore, Madhya Pradesh']) {
    assert.equal(canonicalCity(raw), 'Indore', raw);
  }
});

test('a village with no city in the string is left alone, never half-stripped into a fake city', () => {
  // "Tillore Khurd" is a village in Indore district: only the coordinate lookup can place it
  // (geoReverse reads the city out of the address hierarchy). A pure string normaliser must not
  // hand back a fragment like "Khurd" and call it a city.
  assert.notEqual(canonicalCity('Tillore Khurd'), 'Khurd');
});

test('a real city is never renamed by the normaliser', () => {
  for (const city of ['Indore', 'Mumbai', 'Bengaluru', 'New Delhi', 'Bhopal']) {
    assert.equal(canonicalCity(city), city);
    assert.equal(isKnownCity(city), true);
  }
});

test('a known small town keeps its own name', () => {
  assert.equal(canonicalCity('Rau'), 'Rau');
});
