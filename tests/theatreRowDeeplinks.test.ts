import test from 'node:test';
import assert from 'node:assert/strict';
import { gwAggFromFeed } from '../server/workers/parsers/districtGw';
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
