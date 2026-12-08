import test from 'node:test';
import assert from 'node:assert/strict';
import {
  registerDevice, pollJob, completeJob, deviceEgressFetch, deviceEgressAvailable,
  devicePoolStatus, hostAllowed, verifyDeviceToken, resetDevicePool, tokenFor,
} from '../server/egress/devicePool';

/**
 * OWNER 8 Dec 2026: "residential proxy hai ni apne paas, apne ko aisa technology bnana hai ki humera hr call aisa lge
 * ki rotational proxy hai ... humere paas 500 user hai android mai real user tho ye dikat ni aana chaiye".
 *
 * These tests pin the contract that makes that safe and honest:
 *   - only our partner hosts can ever be fetched (no open proxy),
 *   - a device only answers jobs it was given,
 *   - calls rotate across devices instead of hammering one phone,
 *   - a phone that is off, on mobile data, low on battery or opted out is never used,
 *   - no device means the caller gets null and its own ladder continues.
 */

const KEY = (n: string) => `device-key-${n}-aaaaaaaa`;

function phone(n: string, opts: Partial<{ wifi: boolean; battery: number; optIn: boolean }> = {}) {
  return registerDevice({
    deviceKey: KEY(n),
    wifi: opts.wifi !== false,
    battery: opts.battery ?? 80,
    optIn: opts.optIn !== false,
    appVersion: '1.9.0',
  });
}

test('only partner hosts are ever fetched', () => {
  assert.equal(hostAllowed('https://www.makemytrip.com/hotels/hotel-listing/'), true);
  assert.equal(hostAllowed('https://hermes.goibibo.com/hotels/v12/search/data/v3?searchQuery=Indore'), true);
  assert.equal(hostAllowed('https://digital.dmart.in/api/v3/secure/search/atta'), true);
  assert.equal(hostAllowed('https://example.com/'), false);
  assert.equal(hostAllowed('http://127.0.0.1:8080/admin'), false);
  assert.equal(hostAllowed('not a url'), false);
});

test('an opted-in Wi-Fi phone gets the job and reports the bytes back', async () => {
  resetDevicePool();
  const d = phone('a');
  assert.equal(verifyDeviceToken(d.deviceId, d.token), true);
  assert.equal(verifyDeviceToken(d.deviceId, 'wrong'), false);
  assert.equal(deviceEgressAvailable('makemytrip.com'), true);

  const pending = deviceEgressFetch('https://www.makemytrip.com/hotels/hotel-listing/?city=CTIND', { timeoutMs: 5000 });
  const job = await pollJob(d.deviceId, 2000);
  assert.ok(job, 'the phone must receive the job');
  assert.equal(job!.method, 'GET');
  assert.match(job!.url, /makemytrip\.com/);
  completeJob(d.deviceId, job!.id, { status: 200, body: '<html>hotels</html>', contentType: 'text/html', tookMs: 120 });
  const res = await pending;
  assert.equal(res?.status, 200);
  assert.match(res!.body, /hotels/);
});

test('a phone never answers a job it was not given', async () => {
  resetDevicePool();
  const a = phone('a');
  const b = phone('b');
  const pending = deviceEgressFetch('https://www.goibibo.com/hotels/indore-hotels/', { timeoutMs: 1500 });
  const job = await pollJob(a.deviceId, 1500);
  assert.ok(job);
  assert.equal(completeJob(b.deviceId, job!.id, { status: 200, body: 'stolen' }), false, 'other device refused');
  assert.equal(await pending, null, 'the real caller got nothing invented');
});

test('calls rotate: two jobs in a row do not go to the same phone', async () => {
  resetDevicePool();
  const a = phone('a');
  const b = phone('b');

  const first = deviceEgressFetch('https://www.makemytrip.com/hotels/x', { timeoutMs: 4000 });
  const jobA = await pollJob(a.deviceId, 1000);
  assert.ok(jobA, 'first call lands on the first phone');
  completeJob(a.deviceId, jobA!.id, { status: 200, body: 'ok-1' });
  await first;

  const second = deviceEgressFetch('https://www.makemytrip.com/hotels/y', { timeoutMs: 4000 });
  const jobB = await pollJob(b.deviceId, 1000);
  assert.ok(jobB, 'the same host within 30 s must go to the OTHER phone');
  completeJob(b.deviceId, jobB!.id, { status: 200, body: 'ok-2' });
  assert.equal((await second)?.body, 'ok-2');
});

test('phones that are off Wi-Fi, low on battery or opted out are never used', async () => {
  resetDevicePool();
  phone('mobile-data', { wifi: false });
  phone('low-battery', { battery: 8 });
  phone('opted-out', { optIn: false });
  assert.equal(deviceEgressAvailable('makemytrip.com'), false);
  const res = await deviceEgressFetch('https://www.makemytrip.com/hotels/x', { timeoutMs: 800 });
  assert.equal(res, null, 'no eligible phone means no call, not a slow failure');
});

test('a non-partner URL is refused before any phone is involved', async () => {
  resetDevicePool();
  phone('a');
  const res = await deviceEgressFetch('https://example.com/private', { timeoutMs: 600 });
  assert.equal(res, null);
  const job = await pollJob(phone('a').deviceId, 300);
  assert.equal(job, null, 'nothing was queued for the phone');
});

test('a phone that fails goes into cooldown so the pool self-heals', async () => {
  resetDevicePool();
  const d = phone('a');
  const pending = deviceEgressFetch('https://www.booking.com/searchresults.html', { timeoutMs: 1500 });
  const job = await pollJob(d.deviceId, 1000);
  assert.ok(job);
  completeJob(d.deviceId, job!.id, { status: 0, error: 'timeout' });
  assert.equal(await pending, null, 'a failed fetch is never dressed up as data');
  const stats = devicePoolStatus();
  assert.equal(stats.eligible, 0, 'the failing phone is cooling down');
});

test('the pool reports numbers, never identities', () => {
  resetDevicePool();
  phone('a'); phone('b');
  const stats = devicePoolStatus();
  assert.equal(stats.devices, 2);
  assert.equal(stats.eligible, 2);
  const json = JSON.stringify(stats);
  assert.ok(!json.includes(KEY('a')), 'raw device keys never appear in status');
  assert.equal(typeof tokenFor('x'), 'string');
});
