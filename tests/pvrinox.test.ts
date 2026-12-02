import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PVR_BASE, PVR_SELLER,
  parsePvrCities, pvrCityFor, parsePvrCinemas, pvrFilmInListing, mergePvrFilms,
  pvrTheatreRows, pvrOffer, pvrTitle, pvrMovieSessionsUrl,
} from '../server/workers/parsers/pvrinox';
import type { SourceConfig } from '../server/types';

// OWNER 2 Dec 2026 ("pvr ... fix kro"): PVR INOX used to be a probe-only source that contributed
// nothing to a movie card. These fixtures are the chain's OWN live answers (captured 2 Dec 2026,
// city Indore = 21, cinema 140 = INOX Nexus Indore Central), so the parser is pinned to real
// shapes: city list -> cinema list -> per-cinema movie listing with seat-class fares.
const FIX = path.join(process.cwd(), 'tests', 'fixtures', 'pvrinox');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));

const CITIES = read('cities-indore.json');
const CINEMAS = read('cinemas-indore.json');
const LISTING = read('listing-indore-cinema140.json');

const source = {
  id: 'w_movies_pvrinox',
  name: 'PVR INOX',
  domain: 'pvrinox.com',
  baseUrl: PVR_BASE,
  vertical: 'movies',
} as unknown as SourceConfig;

test('pvr: the chain lists Indore with the centre its cinema call needs', () => {
  const cities = parsePvrCities(CITIES);
  assert.ok(cities.length > 50, `expected the full city list, got ${cities.length}`);
  const indore = cities.find((c) => c.cityName === 'Indore');
  assert.ok(indore, 'Indore must be in PVR INOX own city list');
  assert.equal(indore!.cityId, 21);
  assert.equal(typeof indore!.latitude, 'number');
  assert.equal(typeof indore!.longitude, 'number');
});

test('pvr: a city resolves alias-aware and a non-served locality resolves to nothing', () => {
  const cities = parsePvrCities(CITIES);
  assert.equal(pvrCityFor(cities, 'Indore')?.cityId, 21);
  assert.equal(pvrCityFor(cities, 'indore ')?.cityId, 21);
  assert.equal(pvrCityFor(cities, 'Bangalore')?.cityName, 'Bengaluru');
  assert.match(String(pvrCityFor(cities, 'Delhi')?.cityName), /^Delhi/);
  // A reverse-geocoded revenue village must never be forced onto a PVR city.
  assert.equal(pvrCityFor(cities, 'Tillore Khurd'), null);
});

test('pvr: the cinema list yields numeric theatre ids for Indore', () => {
  const cinemas = parsePvrCinemas(CINEMAS);
  assert.equal(cinemas.length, 4, 'Indore has 4 PVR INOX cinemas');
  for (const c of cinemas) {
    assert.equal(typeof c.theatreId, 'number');
    assert.ok(c.theatreName.length > 3);
  }
  assert.ok(cinemas.some((c) => /Nexus Indore/i.test(c.theatreName)));
  // nearest first
  const d = cinemas.map((c) => c.distance ?? Infinity);
  assert.deepEqual(d, [...d].sort((a, b) => a - b));
});

test('pvr: the searched film carries real seat-class fares from the showtime rows', () => {
  const cinema = parsePvrCinemas(CINEMAS).find((c) => c.theatreId === 140)!;
  const film = pvrFilmInListing(LISTING, cinema, (t) => /yeh prem mol liya/i.test(t));
  assert.ok(film, 'the film is in this cinema listing');
  assert.equal(film!.title, 'Yeh Prem Mol Liya', 'SCREAMING CASE is normalised for the card');
  assert.ok(film!.shows.length >= 1);
  const show = film!.shows[0];
  assert.ok(show.from > 0, 'a show must carry a real fare');
  assert.ok(show.areas.length >= 1, 'seat classes are published per show');
  assert.ok(show.areas.every((a) => a.price > 0));
  assert.ok(show.time.length >= 4, 'the platform time is printed as-is');
});

test('pvr: a different film is never substituted for the searched one', () => {
  const cinema = parsePvrCinemas(CINEMAS).find((c) => c.theatreId === 140)!;
  const film = pvrFilmInListing(LISTING, cinema, (t) => /avengers doomsday/i.test(t));
  assert.equal(film, null);
});

test('pvr: merged film builds a hall table, each row linked to the film own page', () => {
  const cinema = parsePvrCinemas(CINEMAS).find((c) => c.theatreId === 140)!;
  const film = pvrFilmInListing(LISTING, cinema, (t) => /yeh prem mol liya/i.test(t))!;
  const merged = mergePvrFilms([{ cinema, film }])!;
  const rows = pvrTheatreRows(merged, 'Indore');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].theatre, cinema.theatreName);
  assert.ok(rows[0].from > 0);
  assert.match(rows[0].url, /^https:\/\/www\.pvrinox\.com\/moviesessions\/indore\/yeh-prem-mol-liya\/\d+$/);
});

test('pvr: the offer is priced, deeplinked and honest about where the fare came from', () => {
  const cinema = parsePvrCinemas(CINEMAS).find((c) => c.theatreId === 140)!;
  const film = pvrFilmInListing(LISTING, cinema, (t) => /yeh prem mol liya/i.test(t))!;
  const offer = pvrOffer(mergePvrFilms([{ cinema, film }])!, source, 'Indore');
  assert.equal(offer.title, 'Yeh Prem Mol Liya');
  assert.equal(offer.seller, PVR_SELLER);
  assert.ok((offer.price ?? 0) > 0, 'the offer must be priced');
  assert.equal(offer.currency, 'INR');
  assert.match(String(offer.sellerUrl), /pvrinox\.com\/moviesessions\/indore\//);
  const attrs = offer.attributes || {};
  const rows = JSON.parse(String(attrs['theatre_rows']));
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((r: any) => typeof r.url === 'string' && r.url.includes('pvrinox.com')));
  assert.ok(String(attrs['data_note']).includes('PVR INOX'));
  assert.ok((offer.evidence as any).extractedFields.includes('price_min'));
  assert.ok((offer.evidence as any).extractedFields.includes('web_deeplink'));
});

test('pvr: titles keep their own case unless the platform shouts', () => {
  assert.equal(pvrTitle('YEH PREM MOL LIYA'), 'Yeh Prem Mol Liya');
  assert.equal(pvrTitle('GUNMAASTER G9'), 'Gunmaaster G9');
  assert.equal(pvrTitle('Yeh Prem Mol Liya'), 'Yeh Prem Mol Liya');
});

test('pvr: the sessions deeplink needs a city, a film and an id', () => {
  assert.equal(pvrMovieSessionsUrl('Indore', 'Yeh Prem Mol Liya', 37539), 'https://www.pvrinox.com/moviesessions/indore/yeh-prem-mol-liya/37539');
  assert.equal(pvrMovieSessionsUrl('', 'X', 1), '');
  assert.equal(pvrMovieSessionsUrl('Indore', '', 1), '');
});
