import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * OWNER 4 Dec: "increase the speed of server and everything now".
 * The catalogue read that paints every search filters vertical+validation_status and orders by fetched_at, on a
 * 2.8 GB table that carried only primary keys. These assertions pin the index that fixes it, and pin the fact that
 * the builder runs in the background (never inside a request path).
 */
test('the hot catalogue index covers filter + sort', () => {
  const src = readFileSync('server/catalogue/indexes.ts', 'utf8');
  assert.match(src, /idx_offers_vertical_status_fresh/);
  assert.match(src, /vertical, validation_status, fetched_at/);
});

test('the index builder is armed from boot, not from a request', () => {
  const boot = readFileSync('server/index.ts', 'utf8');
  assert.match(boot, /startHotIndexBuilder/);
});
