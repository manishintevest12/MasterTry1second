import test from 'node:test';
import assert from 'node:assert/strict';
import {
  registerDevice, pollJob, completeJob, deviceRenderFetch, deviceRenderAvailable,
  deviceEgressAvailable, devicePoolStatus, resetDevicePool,
} from '../server/egress/devicePool';

/**
 * OWNER 8 Dec: "Booking.com aur Trip.com ka gate JS challenge (DataDome) hai — wahan sirf residential IP kaafi nahi,
 * browser/cookies chahiye; uske liye phone ke WebView se render karana next step hoga."
 *
 * These tests pin the render contract:
 *   - a render job only ever goes to a phone that said it can render,
 *   - a plain-fetch-only phone is never asked to render (and vice versa the render phones still serve fetches),
 *   - a render needs more battery than a fetch,
 *   - no capable phone means the caller gets null immediately instead of waiting out a deadline.
 */

function phone(n: string, opts: Partial<{ webview: boolean; wifi: boolean; battery: number; optIn: boolean }> = {}) {
  return registerDevice({
    deviceKey: `render-key-${n}-bbbbbbbb`,
    wifi: opts.wifi !== false,
    battery: opts.battery ?? 80,
    optIn: opts.optIn !== false,
    webview: opts.webview === true,
    appVersion: '1.8.132',
  });
}

test('a render job only goes to a phone that can render', async () => {
  resetDevicePool();
  const plain = phone('plain');            // fetch-only build
  const renderer = phone('renderer', { webview: true });

  assert.equal(deviceEgressAvailable('booking.com'), true);
  assert.equal(deviceRenderAvailable('booking.com'), true);

  const pending = deviceRenderFetch('https://www.booking.com/searchresults.html?ss=Indore', { waitMs: 2000, timeoutMs: 9000 });

  const toPlain = await pollJob(plain.deviceId, 400);
  assert.equal(toPlain, null, 'a fetch-only phone must never be handed a render job');

  const toRenderer = await pollJob(renderer.deviceId, 3000);
  assert.ok(toRenderer, 'the render-capable phone gets it');
  assert.equal(toRenderer!.kind, 'render');
  assert.equal(toRenderer!.waitMs, 2000);

  completeJob(renderer.deviceId, toRenderer!.id, { status: 200, body: '<html>343 cards</html>', contentType: 'text/html' });
  const res = await pending;
  assert.equal(res?.status, 200);
  assert.match(res!.body, /343 cards/);
});

test('with no render-capable phone the caller is told immediately, not left waiting', async () => {
  resetDevicePool();
  phone('plain-only');
  assert.equal(deviceRenderAvailable('trip.com'), false);
  const started = Date.now();
  const res = await deviceRenderFetch('https://www.trip.com/hotels/list?city=1000', { timeoutMs: 9000 });
  assert.equal(res, null);
  assert.ok(Date.now() - started < 1500, 'fail-closed is immediate, so the ladder can move on');
});

test('a render needs more battery than a plain fetch', () => {
  resetDevicePool();
  phone('low', { webview: true, battery: 25 });
  assert.equal(deviceRenderAvailable('booking.com'), false, '25% is fine for a fetch, not for a render');
  phone('ok', { webview: true, battery: 60 });
  assert.equal(deviceRenderAvailable('booking.com'), true);
});

test('an opted-out or off-Wi-Fi phone never renders', () => {
  resetDevicePool();
  phone('opted-out', { webview: true, optIn: false });
  phone('mobile', { webview: true, wifi: false });
  assert.equal(deviceRenderAvailable('booking.com'), false);
});

test('the pool reports how many phones can render', () => {
  resetDevicePool();
  phone('a', { webview: true });
  phone('b', { webview: true });
  phone('c');
  const stats = devicePoolStatus();
  assert.equal(stats.devices, 3);
  assert.equal(stats.renderCapable, 2);
  assert.equal(stats.rendersServed, 0);
});

test('render phones still serve plain fetches', async () => {
  resetDevicePool();
  const renderer = phone('renderer', { webview: true });
  const pending = deviceRenderFetch('https://www.agoda.com/x', { waitMs: 1500, timeoutMs: 9000 });
  const job = await pollJob(renderer.deviceId, 3000);
  assert.equal(job?.kind, 'render');
  completeJob(renderer.deviceId, job!.id, { status: 200, body: '<html>ok</html>' });
  assert.equal((await pending)?.status, 200);
});
