import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeSourceResult,
  __parkLateResultForTest,
  __takeLateForTest,
  __lateKeyForTest,
  __clearLateForTest,
  type AcquisitionOutcome,
} from '../server/sources/orchestrator';
import type { AdapterResult, ParsedQuery } from '../server/types';

const result = (sourceId: string, n: number): AdapterResult => ({
  sourceId,
  success: true,
  latencyMs: 1200,
  failureClass: null,
  rawItems: Array.from({ length: n }, (_, i) => ({ title: `${sourceId} ${i}`, price: 100 + i })),
} as unknown as AdapterResult);

const empty = (): AcquisitionOutcome => ({ results: [], attempted: [], succeeded: [], failed: [] });

const query = (city: string, depart = '2026-12-20'): ParsedQuery => ({
  rawQuery: 'Indore',
  vertical: 'hotels' as any,
  verticalConfidence: 0.9,
  entityName: 'Indore',
  intent: 'book',
  location: { city, pincode: city === 'Indore' ? '452001' : '403001' },
  travelDates: { depart },
} as ParsedQuery);

test('a late result is parked per search and handed to the next run', () => {
  __clearLateForTest();
  const key = __lateKeyForTest(query('Indore'));
  __parkLateResultForTest(key, result('w_hotels_agoda', 3));
  const taken = __takeLateForTest(key);
  assert.equal(taken.length, 1);
  assert.equal(taken[0].sourceId, 'w_hotels_agoda');
  assert.equal(taken[0].rawItems.length, 3);
});

test('parking twice for one source keeps only the newest answer', () => {
  __clearLateForTest();
  const key = __lateKeyForTest(query('Indore'));
  __parkLateResultForTest(key, result('w_hotels_expedia', 1));
  __parkLateResultForTest(key, result('w_hotels_expedia', 5));
  const taken = __takeLateForTest(key);
  assert.equal(taken.length, 1, 'one entry per source, never two');
  assert.equal(taken[0].rawItems.length, 5, 'the newer answer wins');
});

test('a parked result is scoped to its own search, not another city or date', () => {
  __clearLateForTest();
  __parkLateResultForTest(__lateKeyForTest(query('Indore')), result('w_hotels_agoda', 2));
  assert.equal(__takeLateForTest(__lateKeyForTest(query('Goa'))).length, 0, 'another city must not inherit it');
  assert.equal(__takeLateForTest(__lateKeyForTest(query('Indore', '2026-12-25'))).length, 0, 'another date must not inherit it');
});

test('a live answer replaces its parked twin instead of listing the source twice', () => {
  const outcome = empty();
  const parked = result('w_hotels_agoda', 2);
  outcome.results.push(parked);
  outcome.succeeded.push(parked.sourceId);

  const live = result('w_hotels_agoda', 9);
  mergeSourceResult(outcome, live);

  assert.equal(outcome.results.length, 1, 'no duplicate row for the same source');
  assert.equal(outcome.results[0].rawItems.length, 9, 'the live answer wins');
  assert.equal(outcome.succeeded.filter((s) => s === 'w_hotels_agoda').length, 1, 'succeeded is not repeated');
});

test('a different source still appends', () => {
  const outcome = empty();
  mergeSourceResult(outcome, result('w_hotels_ixigo', 4));
  mergeSourceResult(outcome, result('w_hotels_oyo', 6));
  assert.equal(outcome.results.length, 2);
  assert.deepEqual(outcome.succeeded, ['w_hotels_ixigo', 'w_hotels_oyo']);
});
