import test from 'node:test';
import assert from 'node:assert/strict';
import { diversifyFloorBySeller } from '../server/search/searchOrchestrator';

/**
 * OWNER 8 Dec: the first paint must carry every seller. The floor read is newest-first, so before this a single chatty
 * partner could fill all 40 rows and the screen looked like a two-partner app.
 */
test('one seller cannot crowd out the others', () => {
  const rows: any[] = [];
  for (let i = 0; i < 300; i++) rows.push({ seller: 'FlightNetwork', id: `f${i}` });
  for (let i = 0; i < 20; i++) rows.push({ seller: 'Goibibo', id: `g${i}` });
  for (let i = 0; i < 20; i++) rows.push({ seller: 'Yatra', id: `y${i}` });
  const out = diversifyFloorBySeller(rows, 60, 480);
  const sellers = new Set(out.map((r) => r.seller));
  assert.equal(sellers.size, 3);
  // the thin sellers keep every row they had, and the cap still holds
  assert.equal(out.filter((r) => r.seller === 'Goibibo').length, 20);
  assert.equal(out.filter((r) => r.seller === 'Yatra').length, 20);
  assert.ok(out.length <= 480);
});

test('a single-seller catalogue is passed through, capped', () => {
  const rows = Array.from({ length: 900 }, (_, i) => ({ seller: 'Ixigo', id: `i${i}` }));
  const out = diversifyFloorBySeller(rows, 60, 480);
  assert.equal(out.length, 480);
});
