import test from 'node:test';
import assert from 'node:assert/strict';
import { dropUnpricedRows, enforceRequestedCity } from '../server/search/travelDateGate';

// These pin the three runtime failures the owner pasted from the live host on 1 Dec 2026.

// 1) "cached price-less rows withheld {"vertical":"movies","dropped":13,"kept":0}" — a whole film
//    list was withheld because a seat-band lookup had not answered yet, so the movie tab went blank.
test('an unpriced film list is never blanked by the no-price rule', () => {
  const films = [
    { title: 'Film A', attributes: { showtimes: '[{"time":"10:15 PM"}]' } },
    { title: 'Film B', attributes: { theatres: 'Miraj Cinemas, Indore | Kalyan Cinemas, Indore' } },
    { title: 'Film C', sellerUrl: '/api/out?t=abc' },
  ];
  const r = dropUnpricedRows(films as any, 'movies');
  assert.equal(r.kept.length, 3, 'films with showtimes/theatres/a booking exit survive');
  assert.equal(r.dropped, 0);
});

test('a film row that is nothing but a title is still withheld', () => {
  const films = [
    { title: 'Real film', attributes: { theatres: 'Miraj Cinemas, Indore | Kalyan Cinemas, Indore' } },
    { title: 'Bare row', attributes: {} },
  ];
  const r = dropUnpricedRows(films as any, 'movies');
  assert.equal(r.kept.length, 1);
  assert.equal((r.kept[0] as any).title, 'Real film');
  assert.equal(r.dropped, 1);
});

test('a priced film list is untouched, and an all-empty film list still answers', () => {
  const priced = [{ title: 'A', primaryPrice: 92, attributes: {} }];
  assert.equal(dropUnpricedRows(priced as any, 'movies').kept.length, 1);
  const allBare = [{ title: 'A', attributes: {} }, { title: 'B', attributes: {} }];
  assert.equal(dropUnpricedRows(allBare as any, 'movies').kept.length, 2, 'empty beats blank');
});

test('e-commerce keeps the strict rule: no price, no card', () => {
  const rows = [{ title: 'Phone', primaryPrice: 0 }, { title: 'Other', primaryPrice: 12000 }];
  const r = dropUnpricedRows(rows as any, 'ecommerce');
  assert.equal(r.kept.length, 1);
  assert.equal(r.dropped, 1);
});

// 2) An Indore search answered with Rudrapur halls (owner saw this on the site).
test('a film row selling tickets in another city is dropped', () => {
  const rows = [
    { title: 'Yeh Prem Mol Liya', attributes: { 'booking url': 'https://in.bookmyshow.com/movies/RUDP/rudrapur/buytickets/ET00496261/20261201' } },
    { title: 'Yeh Prem Mol Liya', attributes: { 'booking url': 'https://in.bookmyshow.com/movies/IND/indore/buytickets/ET00496261/20261201' } },
  ];
  const r = enforceRequestedCity(rows as any, 'movies', 'Indore');
  assert.equal(r.kept.length, 1);
  assert.match(String((r.kept[0] as any).attributes['booking url']), /indore/);
  assert.equal(r.droppedCities['rudrapur'], 1);
});

test('a film row that names no city is left alone', () => {
  const rows = [{ title: 'District film', attributes: { theatres: 'Miraj Cinemas : Velocity III' } }];
  const r = enforceRequestedCity(rows as any, 'movies', 'Indore');
  assert.equal(r.kept.length, 1, 'unknown city must not empty an honest film list');
});

test('city spellings still match for films (Bangalore / Bengaluru)', () => {
  const rows = [{ title: 'X', attributes: { 'booking url': 'https://in.bookmyshow.com/movies/BANG/bengaluru/buytickets/ET1/20261201' } }];
  assert.equal(enforceRequestedCity(rows as any, 'movies', 'Bangalore').kept.length, 1);
});

test('hotels keep their existing gate', () => {
  const rows = [{ title: 'Goa resort', location: { city: 'Goa' } }];
  const r = enforceRequestedCity(rows as any, 'hotels', 'Indore');
  assert.equal(r.kept.length, 0);
});

// Owner 1 Dec 2026: BookMyShow's listing ships rows for every city, so an Indore movie search
// answered with Mumbai / NCR / Udaipur cinemas. Every publisher names its city in the row's own
// URL; the shared city vocabulary is what reads it, not a hand-written regex per publisher.
test('a TicketNew row selling in another city is dropped, its Indore sibling is kept', () => {
  const rows = [
    { title: 'Film', sellerUrl: 'https://www.ticketnew.com/indore/movies/film/tickets/123' },
    { title: 'Film', sellerUrl: 'https://www.ticketnew.com/chennai/movies/film/tickets/123' },
  ];
  const r = enforceRequestedCity(rows as any, 'movies', 'Indore');
  assert.equal(r.kept.length, 1);
  assert.match(String((r.kept[0] as any).sellerUrl), /indore/);
  assert.equal(r.droppedCities['chennai'], 1);
});

test('NCR / Udaipur rows cannot reach an Indore film answer', () => {
  const rows = [
    { title: 'A', attributes: { 'booking url': 'https://in.bookmyshow.com/movies/NCR/delhi/buytickets/ET1/20261202' } },
    { title: 'B', attributes: { 'booking url': 'https://in.bookmyshow.com/movies/UJN/udaipur/buytickets/ET2/20261202' } },
    { title: 'C', attributes: { 'booking url': 'https://in.bookmyshow.com/movies/IND/indore/buytickets/ET3/20261202' } },
  ];
  const r = enforceRequestedCity(rows as any, 'movies', 'Indore');
  assert.equal(r.kept.length, 1);
  assert.equal((r.kept[0] as any).title, 'C');
  assert.equal(r.dropped, 2);
});

test('a film page URL (no buytickets segment) is read for its city too', () => {
  const rows = [
    { title: 'Film', attributes: { 'movie page url': 'https://in.bookmyshow.com/movies/indore/film/ET00496261' } },
    { title: 'Film', attributes: { 'movie page url': 'https://in.bookmyshow.com/movies/udaipur/film/ET00496261' } },
  ];
  assert.equal(enforceRequestedCity(rows as any, 'movies', 'Indore').kept.length, 1);
});
