import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectSources, isSlowSource } from '../server/sources/registry';
import { registerDevice, resetDevicePool, devicePoolStatus } from '../server/egress/devicePool';
import type { ParsedQuery } from '../server/types';

const hotelsQuery = (): ParsedQuery => ({
  rawQuery: 'hotels in Indore',
  vertical: 'hotels' as any,
  verticalConfidence: 0.9,
  entityName: 'Indore',
  intent: 'book',
  location: { city: 'Indore', pincode: '452001' },
  travelDates: { depart: '2026-12-20', return: '2026-12-22' },
} as ParsedQuery);

const ids = (q: ParsedQuery) => selectSources(q).map((s) => s.id);

test('with no phone online the slow hotel partners stay off the search (warmer only)', () => {
  resetDevicePool();
  const selected = ids(hotelsQuery());
  for (const slow of ['w_hotels_goibibo', 'w_hotels_booking', 'w_hotels_mmt']) {
    assert.ok(isSlowSource(slow), `${slow} is still a slow source`);
    assert.ok(!selected.includes(slow), `${slow} must not run inline without a device`);
  }
});

test('once a phone can fetch, Goibibo / Booking / MakeMyTrip are selected inline', () => {
  resetDevicePool();
  registerDevice({
    deviceKey: 'test-device-0001',
    appVersion: '1.8.132',
    optIn: true,
    wifi: true,
    battery: 80,
    webview: true,
  } as any);
  assert.equal(devicePoolStatus().eligible, 1, 'the pool reports one eligible phone');

  const selected = ids(hotelsQuery());
  for (const slow of ['w_hotels_goibibo', 'w_hotels_booking', 'w_hotels_mmt']) {
    assert.ok(selected.includes(slow), `${slow} must be attempted through the device rung`);
  }
  resetDevicePool();
});

test('a device that has not opted in does not pull the partners back inline', () => {
  resetDevicePool();
  registerDevice({
    deviceKey: 'test-device-0002',
    appVersion: '1.8.132',
    optIn: false,
    wifi: true,
    battery: 80,
    webview: true,
  } as any);
  assert.equal(devicePoolStatus().eligible, 0);
  assert.ok(!ids(hotelsQuery()).includes('w_hotels_goibibo'));
  resetDevicePool();
});
