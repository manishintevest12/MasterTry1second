import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// OWNER 2 Dec 2026 (screenshots: web card listed BookMyShow / District / TicketNew, app card only
// BookMyShow). The measured production answer named the cause:
//   w_movies_district   -> "Cannot access 'cityName2' before initialization"
//   w_movies_ticketnew  -> EMPTY_RESPONSE (www.ticketnew.com 301s to the apex)
//   w_movies_cinepolis  -> EMPTY_RESPONSE (its guest API host is DNS-dead)
// District's crash was a temporal dead zone: the seat-link block read `cityName` while the very
// same scope declared it further down, and esbuild renames the shadowed copy to `cityName2`.
// A unit test cannot run the bundled worker, so this pins the ORDER that makes the crash impossible.
const SRC = fs.readFileSync(path.join(process.cwd(), 'server', 'workers', 'verticals', 'movies.ts'), 'utf8');

function enrichBody(): string {
  const start = SRC.indexOf('async function enrichWithGw(');
  assert.ok(start > 0, 'enrichWithGw must exist');
  const end = SRC.indexOf('\n}\n', start);
  return SRC.slice(start, end > start ? end : undefined);
}

test('the city used by every seat link is declared before its first use', () => {
  const body = enrichBody();
  const decl = body.indexOf('const cityName =');
  assert.ok(decl > 0, 'enrichWithGw must declare cityName');
  const firstUse = body.indexOf('city: cityName');
  assert.ok(firstUse > 0, 'enrichWithGw must use cityName in a seat link');
  assert.ok(decl < firstUse, 'cityName is read before it is initialised (TDZ) — District would crash');
});

test('the show date is declared before the seat links that need it', () => {
  const body = enrichBody();
  const decl = body.indexOf('const showDate =');
  const firstUse = body.indexOf('dateISO: showDate');
  assert.ok(decl > 0 && firstUse > 0 && decl < firstUse, 'showDate is read before it is initialised');
});

test('every enrichment call hands over the city, so TicketNew links can be built', () => {
  const calls = SRC.match(/enrichWithGw\(o, aggs, '[a-z]+'[^)]*\)/g) || [];
  assert.ok(calls.length >= 3, `expected the district/ticketnew/cinepolis calls, got ${calls.length}`);
  for (const call of calls) {
    assert.match(call, /,\s*city\s*\)$/, `a call omits the city: ${call}`);
  }
});

test('TicketNew is fetched on the apex host, the one that answers without a redirect', () => {
  const parser = fs.readFileSync(path.join(process.cwd(), 'server', 'workers', 'parsers', 'ticketnew.ts'), 'utf8');
  assert.match(parser, /export const TICKETNEW_BASE = 'https:\/\/ticketnew\.com';/);
  assert.doesNotMatch(parser, /TICKETNEW_BASE = 'https:\/\/www\.ticketnew\.com'/);
});
