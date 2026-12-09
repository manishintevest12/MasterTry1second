import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rememberHostSession,
  sessionCookieHeader,
  cookiePairs,
  __clearHostSessions,
  __hostSessionHosts,
} from '../server/egress/hostSessions';

test('the session a phone earned is readable by every later request for that host', () => {
  __clearHostSessions();
  rememberHostSession('https://www.booking.com/searchresults.html', 'datadome=abc123; Path=/; HttpOnly');
  assert.equal(sessionCookieHeader('https://www.booking.com/hotels/indore'), 'datadome=abc123');
  assert.equal(sessionCookieHeader('www.booking.com'), 'datadome=abc123');
  assert.equal(sessionCookieHeader('https://www.agoda.com/x'), '', 'another host gets nothing');
  __clearHostSessions();
});

test('a WebView document.cookie string and a set-cookie list both parse', () => {
  assert.deepEqual(cookiePairs('ak_bmsc=zzz; bm_sv=yyy'), ['ak_bmsc=zzz', 'bm_sv=yyy']);
  assert.deepEqual(cookiePairs(['a=1; Path=/', 'b=2; Secure']), ['a=1', 'b=2']);
  assert.deepEqual(cookiePairs('sess=1; Domain=.expedia.com; Expires=Wed, 09 Dec 2026 10:00:00 GMT'), ['sess=1']);
});

test('attributes are never stored as cookies', () => {
  __clearHostSessions();
  rememberHostSession('https://www.goibibo.com/hotels/', 'ci=42; Path=/; Domain=.goibibo.com; HttpOnly; SameSite=Lax');
  assert.equal(sessionCookieHeader('www.goibibo.com'), 'ci=42');
  __clearHostSessions();
});

test('a newer cookie value replaces the older one for the same name', () => {
  __clearHostSessions();
  rememberHostSession('https://www.makemytrip.com/hotels/', 'a=1; b=2');
  rememberHostSession('https://www.makemytrip.com/hotels/', 'b=3');
  const jar = sessionCookieHeader('www.makemytrip.com');
  assert.ok(jar.includes('a=1'));
  assert.ok(jar.includes('b=3'));
  assert.ok(!jar.includes('b=2'));
  __clearHostSessions();
});

test('hosts are kept apart', () => {
  __clearHostSessions();
  rememberHostSession('https://www.booking.com/x', 'bk=1');
  rememberHostSession('https://www.hotels.com/x', 'hc=2');
  assert.deepEqual(__hostSessionHosts().sort(), ['www.booking.com', 'www.hotels.com']);
  assert.equal(sessionCookieHeader('www.booking.com'), 'bk=1');
  assert.equal(sessionCookieHeader('www.hotels.com'), 'hc=2');
  __clearHostSessions();
});
