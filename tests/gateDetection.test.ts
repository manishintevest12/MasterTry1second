import test from 'node:test';
import assert from 'node:assert/strict';
import { isGatedResponse } from '../server/sources/edgeRelay';

/**
 * OWNER 8 Dec: "results accurate and fast hone chaiye bina kissi rukawat se".
 *
 * A rung that comes back with a challenge page must never be counted as a result: a captcha where the hotel list
 * should be is worse than an honest miss, and it also wastes the next rung's time. These cases are the walls we
 * actually hit in the 8 Dec sweep.
 */
test('DataDome challenges are gated, not results', () => {
  assert.equal(isGatedResponse(200, '<html><script src="https://geo.captcha-delivery.com/captcha/"></script></html>'), true);
  assert.equal(isGatedResponse(200, '<html><body>Please verify you are a human</body></html>'), true);
  assert.equal(isGatedResponse(200, '<html><body>Access Denied</body></html>'), true);
});

test('the Akamai 8-byte stub MMT returns is gated', () => {
  assert.equal(isGatedResponse(200, '200-OK'), true);
});

test('a real listing page is not gated', () => {
  const body = '<html><body>' + '<div class="hotel">Radisson Blu Indore</div>'.repeat(80) + '</body></html>';
  assert.equal(isGatedResponse(200, body), false);
});
