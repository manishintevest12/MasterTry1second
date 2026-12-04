import test from 'node:test';
import assert from 'node:assert/strict';
import { cfRenderState } from '../server/sources/rescueFetch';

/**
 * OWNER 4 Dec boot log: "Cloudflare Browser Rendering disabled after a credential refusal {10000 Authentication error,
 * retryInH: 3}". A flat three-hour lockout meant a key fixed at 16:10 still left Goibibo/Booking/MMT dead until 19:00.
 */
test('the browser rung reports its pause state to the operator', () => {
  const s = cfRenderState();
  assert.equal(typeof s.denied, 'boolean');
  assert.equal(typeof s.streak, 'number');
  // no refusal yet in this process: nothing is paused, nothing to explain
  assert.equal(s.denied, false);
  assert.equal(s.until, null);
  assert.equal(s.retryInMin, 0);
  assert.ok('lastRefusal' in s);
});
