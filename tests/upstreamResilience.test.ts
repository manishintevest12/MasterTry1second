import test from 'node:test';
import assert from 'node:assert/strict';
import { rescueRungs } from '../server/sources/rescueFetch';

/**
 * OWNER 4 Dec: the blocked partners had to be fixed, not excused. The reader rung is the free transport that can
 * actually serve them (measured: Amazon.in through the reader with x-respond-with: html = 1.27 MB, 16 priced items),
 * so it must exist in the ladder whenever the paid and own rungs are absent.
 */
test('the free reader is part of the rescue ladder', () => {
  const rungs = rescueRungs();
  assert.ok(rungs.includes('reader'), `reader missing from ${rungs.join(',')}`);
  assert.ok(rungs.includes('direct'));
});
