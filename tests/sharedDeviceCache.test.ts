import { test } from 'node:test';
import assert from 'node:assert/strict';
import { __throughDeviceCacheForTest, __deviceCacheStats, __clearDeviceCache } from '../server/sources/rescueFetch';

const page = (body: string) => ({ status: 200, body });

test('the same URL is fetched once and every later caller gets the cached answer', async () => {
  __clearDeviceCache();
  let calls = 0;
  const load = async () => { calls += 1; return page(`<html>hotels ${calls}</html>`); };

  const first = await __throughDeviceCacheForTest('fetch', 'https://www.goibibo.com/hotels/indore', load);
  const second = await __throughDeviceCacheForTest('fetch', 'https://www.goibibo.com/hotels/indore', load);
  const third = await __throughDeviceCacheForTest('fetch', 'https://www.goibibo.com/hotels/indore', load);

  assert.equal(calls, 1, 'one device job, not one per caller');
  assert.equal(first.body, second.body);
  assert.equal(second.body, third.body, 'every user sees the same answer for the same search');
});

test('concurrent callers for one URL share a single in-flight device job', async () => {
  __clearDeviceCache();
  let calls = 0;
  let release: (v: { status: number; body: string }) => void = () => {};
  const gate = new Promise<{ status: number; body: string }>((r) => { release = r; });
  const load = async () => { calls += 1; return gate; };

  const all = Promise.all([
    __throughDeviceCacheForTest('render', 'https://www.booking.com/hotels/indore', load),
    __throughDeviceCacheForTest('render', 'https://www.booking.com/hotels/indore', load),
    __throughDeviceCacheForTest('render', 'https://www.booking.com/hotels/indore', load),
  ]);
  assert.equal(__deviceCacheStats().inflight, 1, 'only one job is in flight');
  release(page('<html>booking indore</html>'));
  const [a, b, c] = await all;

  assert.equal(calls, 1, 'the pool was asked once');
  assert.equal(a.body, b.body);
  assert.equal(b.body, c.body);
  assert.equal(__deviceCacheStats().inflight, 0, 'the in-flight entry is released');
});

test('a different URL is a different cache entry', async () => {
  __clearDeviceCache();
  let calls = 0;
  const load = async () => { calls += 1; return page(`<html>${calls}</html>`); };

  await __throughDeviceCacheForTest('fetch', 'https://www.makemytrip.com/hotels/indore', load);
  await __throughDeviceCacheForTest('fetch', 'https://www.makemytrip.com/hotels/bhopal', load);
  assert.equal(calls, 2, 'another city is another fetch');
});

test('fetch and render of the same URL do not collide', async () => {
  __clearDeviceCache();
  let calls = 0;
  const load = async () => { calls += 1; return page(`<html>${calls}</html>`); };

  await __throughDeviceCacheForTest('fetch', 'https://www.booking.com/x', load);
  await __throughDeviceCacheForTest('render', 'https://www.booking.com/x', load);
  assert.equal(calls, 2, 'a challenge page from fetch must never be served to a render caller');
});

test('an oversized body is not cached', async () => {
  __clearDeviceCache();
  let calls = 0;
  const load = async () => { calls += 1; return page('x'.repeat(2_000_000)); };

  await __throughDeviceCacheForTest('fetch', 'https://www.yatra.com/hotels/huge', load);
  await __throughDeviceCacheForTest('fetch', 'https://www.yatra.com/hotels/huge', load);
  assert.equal(calls, 2, 'a body above the cap is re-fetched rather than pinned in memory');
});
