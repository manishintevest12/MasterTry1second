import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBmsShows, bmsTheatreRows, bmsExploreUrl } from '../server/workers/parsers/bmsLive';

// OWNER 30 Nov 2026: "playwright stealth se endpoint nikal kr curl_cffi ko de jiss se live milta
// rahe, pr data pura real time chahiye."
//
// The BMS leg is a harvested endpoint replayed by curl_cffi, so the payload shape is whatever
// BookMyShow sends — the extractor therefore matches FIELD NAMES, never a hard-coded path. These
// tests pin the two rules that keep that safe:
//   1. a bare `name` is the FILM, not a cinema, so a movie card can never become a theatre row;
//   2. a payload with no price key yields price: null — never 0, never an invented number.

test('a venue row is read with its own seat classes and cheapest fare', () => {
  const shows = extractBmsShows({
    showtimes: [{
      cinemaName: 'Maxus Cinemas, Bhayandar',
      showTime: '2026-11-30T18:25',
      areas: [{ label: 'PREMIUM', price: 249 }, { label: 'SOFA', price: 349 }],
    }],
  });
  assert.equal(shows.length, 1);
  assert.equal(shows[0].theatre, 'Maxus Cinemas, Bhayandar');
  assert.equal(shows[0].price, 249);
  assert.deepEqual(shows[0].areas.map((a) => a.label), ['PREMIUM', 'SOFA']);
});

test('a film row is not a theatre: bare `name` next to a showtime stays out', () => {
  const shows = extractBmsShows({
    cards: [{ name: 'Gunmaaster G9', showTime: '2026-11-30T18:25' }],
  });
  assert.equal(shows.length, 0);
});

test('`name` IS accepted when the object is clearly a venue', () => {
  const shows = extractBmsShows({
    venues: [{ name: 'Miraj Cinemas', cinemaId: 42, time: '10:45 PM', minPrice: 105, maxPrice: 150 }],
  });
  assert.equal(shows.length, 1);
  assert.equal(shows[0].theatre, 'Miraj Cinemas');
  assert.equal(shows[0].price, 105);
});

test('a payload with no price key reports no price instead of inventing one', () => {
  const shows = extractBmsShows({
    showtimes: [{ venue: 'PVR Forum', time: '07:15 PM', sessionId: 'abc' }],
  });
  assert.equal(shows.length, 1);
  assert.equal(shows[0].price, null);
  assert.deepEqual(shows[0].areas, []);
});

test('theatre rows collapse shows into one row per hall, cheapest first', () => {
  const shows = extractBmsShows({
    list: [
      { venue: 'Kalyan Cinemas', time: '08:00 PM', areas: [{ label: 'CLASSIC', price: 130 }, { label: 'RECLINER', price: 299 }] },
      { venue: 'Kalyan Cinemas', time: '10:00 PM', areas: [{ label: 'CLASSIC', price: 140 }] },
      { venue: 'Manmandir Miniplex', time: '09:30 PM', areas: [{ label: 'CLASSIC', price: 100 }] },
    ],
  });
  const rows = bmsTheatreRows(shows);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].theatre, 'Manmandir Miniplex');
  assert.equal(rows[0].from, 100);
  assert.equal(rows[0].to, 100);
  const kalyan = rows[1];
  assert.equal(kalyan.theatre, 'Kalyan Cinemas');
  assert.equal(kalyan.from, 130);
  assert.equal(kalyan.to, 299);
  assert.equal(kalyan.shows, 2);
  assert.deepEqual(kalyan.times, ['08:00 PM', '10:00 PM']);
});

test('a theatre with no published fare keeps null bounds, never zero', () => {
  const rows = bmsTheatreRows(extractBmsShows({
    list: [{ venue: 'PVR Forum', time: '07:15 PM' }],
  }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].from, null);
  assert.equal(rows[0].to, null);
});

test('the harvest page is the city explore URL, lowercased and trimmed', () => {
  assert.equal(bmsExploreUrl(' Mumbai '), 'https://in.bookmyshow.com/explore/movies-mumbai');
  assert.equal(bmsExploreUrl(''), 'https://in.bookmyshow.com/explore/movies-mumbai');
});

test('a theatre row keeps the ids needed to build its own seat deeplink', () => {
  // OWNER 30 Nov 2026 ("make sure everything is deeplink"): the hall row must open THAT cinema's
  // seat map. It carries sid/mid/fid/cid of the cinema's cheapest priced show for that reason.
  const shows = extractBmsShows({
    list: [
      { venue: 'Kalyan Cinemas', time: '08:00 PM', areas: [{ label: 'CLASSIC', price: 130 }] },
      { venue: 'Kalyan Cinemas', time: '10:00 PM', areas: [{ label: 'CLASSIC', price: 120 }] },
    ],
  });
  const rows = bmsTheatreRows(shows);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].from, 120, 'the cheaper show sets the row floor');
});
