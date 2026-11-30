import test from 'node:test';
import assert from 'node:assert/strict';
import { gwAggFromFeed, theatreRowsFromShows } from '../server/workers/parsers/districtGw';
import { movieSeatLink } from '../server/affiliate/movieSeatLink';

// OWNER 30 Nov 2026: "make sure everything is deeplink."
//
// The theatre table added today listed halls with prices but nothing to tap, which is a dead end
// for a shopper. Each GwTheatreRow now carries the ids of that hall's CHEAPEST priced show, so the
// row itself can open the hall's seat map. These tests pin the selection rule (cheapest wins) and
// that the ids really build a seat-layout URL.

const movie = { mid: '12345', frmtId: 'ET1', name: 'Gunmaaster G9', contentId: 98765 };

const feed = (sessions: any[]) => ({
  cinemas: new Map<number, string>([[501, 'Kalyan Cinemas']]),
  shows: sessions.map((s) => ({ ...s, __cinemaId: 501 })),
}) as any;

const session = (sid: string, time: string, price: number, fid = 'fid-a') => ({
  sid, showTime: `2026-11-30T${time}`, fid,
  areas: [{ label: 'CLASSIC', price }],
});

test('the row links the CHEAPEST priced show, not the first one listed', () => {
  const agg = gwAggFromFeed('indore', movie as any, feed([
    session('s1', '20:00', 299),
    session('s2', '22:15', 130),
    session('s3', '23:30', 180),
  ]));
  assert.ok(agg);
  const row = agg!.theatreRows[0];
  assert.equal(row.from, 130);
  assert.equal(row.to, 299);
  assert.equal(row.shows, 3);
  assert.equal(row.link?.sid, 's2');
  assert.equal(row.link?.price, 130);
});

test('that link really builds a seat-layout deeplink for the hall', () => {
  const agg = gwAggFromFeed('indore', movie as any, feed([session('s2', '22:15', 130)]));
  const row = agg!.theatreRows[0];
  const url = movieSeatLink({
    host: 'district',
    city: 'Indore',
    cinemaId: row.cinemaId,
    cinemaName: row.theatre,
    sid: row.link?.sid,
    mid: row.link?.mid,
    cid: row.cinemaId,
    fid: row.link?.fid,
    contentId: row.link?.contentId as any,
    dateISO: '2026-11-30',
  });
  assert.match(url, /^https:\/\/www\.district\.in\//);
  assert.match(url, /seat-layout/);
  assert.ok(url.includes('2026-11-30'), 'the link is dated for today');
});

test('a hall whose shows carry no fare is dropped, so no row links to nothing', () => {
  const agg = gwAggFromFeed('indore', movie as any, feed([
    { sid: 's9', showTime: '2026-11-30T21:00', fid: 'fid-a', areas: [] },
  ]));
  // No price anywhere means no aggregate at all: the worker then shows no theatre table.
  assert.equal(agg, null);
});

test('a table is derived from shows when the aggregate predates it', () => {
  // Live case 30 Nov: a card arrived with real showtimes but no theatreRows (a cached/fallback
  // aggregate), so the hall table and its deeplinks vanished. The table is now derived from the
  // shows we already hold — same rows, same links, no extra network call.
  const rows = theatreRowsFromShows([
    { time: '10:15 PM', theatre: 'Miraj Cinemas', cinemaId: 7709, areas: [{ label: 'PLATINUM', price: 170 }], sid: 's1', mid: 'm1', fid: 'f1' },
    { time: '07:00 PM', theatre: 'Miraj Cinemas', cinemaId: 7709, areas: [{ label: 'PLATINUM', price: 130 }], sid: 's2', mid: 'm1', fid: 'f1' },
    { time: '09:00 PM', theatre: 'Manmandir Miniplex', cinemaId: 88, areas: [{ label: 'CLASSIC', price: 100 }], sid: 's3', mid: 'm1', fid: 'f1' },
  ] as any);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].theatre, 'Manmandir Miniplex');
  assert.equal(rows[0].from, 100);
  const miraj = rows[1];
  assert.equal(miraj.from, 130);
  assert.equal(miraj.to, 170);
  assert.equal(miraj.shows, 2);
  assert.equal(miraj.link?.sid, 's2', 'the cheapest show owns the row deeplink');
});

test('deriving from shows never invents a hall or a fare', () => {
  assert.deepEqual(theatreRowsFromShows([] as any), []);
  assert.deepEqual(theatreRowsFromShows([{ time: '7:00 PM', theatre: 'PVR', areas: [] }] as any), []);
  assert.deepEqual(theatreRowsFromShows([{ time: '7:00 PM', theatre: '', areas: [{ label: 'A', price: 100 }] }] as any), []);
});
