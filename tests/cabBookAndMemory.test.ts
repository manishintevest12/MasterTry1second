import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberGood, recallGood, clearLastGood as _resetGood } from '../server/search/lastKnownGood';

/**
 * OWNER 10 Dec: "cab mai rapido kabhi aata hai, kabhi ni aata hai isko fix kro".
 *
 * Measured on production with the same question: one sweep answered 23 rows (Uber 12, Ola 7, Rapido 4), the next
 * answered 7 rows (Ola only). The thin sweep counted as "finished" and replaced the good memory, so every replay after
 * it was thin too. A cab answer may not lose a seller the previous one held.
 */
test('a thin cab sweep cannot erase a seller the previous answer already held', () => {
  _resetGood();
  const input = { vertical: 'cab', query: 'Rajwada Indore to Airport Indore cab', city: 'Indore' };
  rememberGood(input, [
    { seller: 'Uber', id: 'u1' }, { seller: 'Ola', id: 'o1' }, { seller: 'Rapido', id: 'r1' },
  ]);
  rememberGood(input, [{ seller: 'Ola', id: 'o2' }]);
  const hit = recallGood(input);
  assert.ok(hit, 'memory must exist');
  const sellers = new Set((hit!.rows || []).map((r: any) => String(r.seller).toLowerCase()));
  assert.ok(sellers.has('uber'), 'Uber must survive a sweep that lost it');
  assert.ok(sellers.has('rapido'), 'Rapido must survive a sweep that lost it');
  // The fresh row for the seller that DID answer wins (new price, same seller, no duplicate).
  const ola = (hit!.rows || []).filter((r: any) => r.seller === 'Ola');
  assert.equal(ola.length, 1);
  assert.equal(ola[0].id, 'o2');
});

test('other verticals still replace their memory wholesale', () => {
  _resetGood();
  const input = { vertical: 'hotels', query: 'hotels in Indore', city: 'Indore' };
  rememberGood(input, [{ seller: 'Agoda', id: 'a1' }, { seller: 'OYO', id: 'y1' }]);
  rememberGood(input, [{ seller: 'Agoda', id: 'a2' }]);
  const hit = recallGood(input)!;
  assert.deepEqual((hit.rows || []).map((r: any) => r.id), ['a2']);
});
