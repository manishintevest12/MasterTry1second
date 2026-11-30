import test from 'node:test';
import assert from 'node:assert/strict';
import { movieTitleMatches, type GwMovieLite } from '../server/workers/parsers/districtGw';

// OWNER 30 Nov 2026: the movie worker now fetches ONLY the film the shopper asked for (one
// listing call + one sessions call, ~600ms, every cinema in the city) instead of walking every
// title in the city, which measured 5.4s in Mumbai. This matcher decides which titles that
// targeted call fetches, so it must be strict: a wrong pick prices the wrong film.

const movie = (name: string, sessionCount = 10): GwMovieLite => ({
  mid: name, frmtId: name, name, contentId: null, posterUrl: null, censor: null,
  durationMin: null, genres: null, sessionCount,
});

const CITY = [
  movie('Ramayana'),
  movie('Namit Malhotra\'s Ramayana'),
  movie('Drishyam'),
  movie('Drishyam 2'),
  movie('Gunmaaster G9'),
  movie('Yeh Prem Mol Liya'),
];

test('an exact title matches only itself', () => {
  assert.deepEqual(movieTitleMatches(CITY, 'Gunmaaster G9').map((m) => m.name), ['Gunmaaster G9']);
});

test('a longer query still finds the plain card (containment one way)', () => {
  const names = movieTitleMatches(CITY, "Namit Malhotra's Ramayana").map((m) => m.name);
  assert.ok(names.includes('Namit Malhotra\'s Ramayana'));
  // "Ramayana" is a subset of the longer title, so both are legitimately the same film.
  assert.ok(names.includes('Ramayana'));
  assert.ok(!names.includes('Drishyam'));
});

test('sequel numbers must agree: Drishyam never borrows Drishyam 2', () => {
  assert.deepEqual(movieTitleMatches(CITY, 'Drishyam').map((m) => m.name), ['Drishyam']);
  assert.deepEqual(movieTitleMatches(CITY, 'Drishyam 2').map((m) => m.name), ['Drishyam 2']);
});

test('a one-word query finds the longer title it is contained in', () => {
  // This is the same rule that lets "ramayana" find "Namit Malhotra's Ramayana": full
  // containment in EITHER direction. What stops a wrong film being priced is the sequel-number
  // rule, not the token count (see the Drishyam test above).
  assert.deepEqual(movieTitleMatches(CITY, 'Prem').map((m) => m.name), ['Yeh Prem Mol Liya']);
  assert.deepEqual(movieTitleMatches(CITY, 'Ramayana').map((m) => m.name).sort(),
    ['Namit Malhotra\'s Ramayana', 'Ramayana']);
});

test('a film that is not playing in this city matches nothing', () => {
  assert.deepEqual(movieTitleMatches(CITY, 'Kalki 2898 AD'), []);
});

test('an empty query never matches the whole city', () => {
  assert.deepEqual(movieTitleMatches(CITY, ''), []);
  assert.deepEqual(movieTitleMatches(CITY, '   '), []);
});

test('matches come back busiest-first, so the widest format is priced first', () => {
  const busy = [movie('Ramayana', 4), movie('Ramayana', 90), movie('Ramayana', 30)];
  const out = movieTitleMatches(busy, 'Ramayana');
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((m) => m.sessionCount), [90, 30, 4]);
});
