import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rememberHostSession,
  sessionCookieHeader,
  __clearHostSessions,
} from '../server/egress/devicePool';

test('a cookie the phone earned is remembered for that host only', () => {
  __clearHostSessions();
  rememberHostSession('https://www.booking.com/searchresults.html', 'datadome=abc123; Path=/; HttpOnly');
  assert.equal(sessionCookieHeader('https://www.booking.com/hotels/indore'), 'datadome=abc123');
  assert.equal(sessionCookieHeader('https://www.makemytrip.com/hotels'), '', 'another host has no session');
  __clearHostSessions();
});

test('several set-cookie lines are merged, later values winning', () => {
  __clearHostSessions();
  rememberHostSession('https://www.goibibo.com/hotels/', ['a=1; Path=/', 'b=2; Path=/']);
  rememberHostSession('https://www.goibibo.com/hotels/', 'b=3; Path=/');
  const jar = sessionCookieHeader('www.goibibo.com');
  assert.ok(jar.includes('a=1'));
  assert.ok(jar.includes('b=3'), 'the newer value replaces the older one');
  assert.ok(!jar.includes('b=2'));
  __clearHostSessions();
});

test('a WebView document.cookie string is accepted too', () => {
  __clearHostSessions();
  rememberHostSession('https://www.hotels.com/x', 'ak_bmsc=zzz; bm_sv=yyy');
  assert.equal(sessionCookieHeader('www.hotels.com'), 'ak_bmsc=zzz; bm_sv=yyy');
  __clearHostSessions();
});

test('cookie attributes are never stored as cookies', () => {
  __clearHostSessions();
  rememberHostSession('https://www.expedia.com/x', 'sess=1; Path=/; Domain=.expedia.com; Secure; HttpOnly');
  assert.equal(sessionCookieHeader('www.expedia.com'), 'sess=1');
  __clearHostSessions();
});

test('a host with no session yields an empty header', () => {
  __clearHostSessions();
  assert.equal(sessionCookieHeader('https://www.agoda.com/x'), '');
});
