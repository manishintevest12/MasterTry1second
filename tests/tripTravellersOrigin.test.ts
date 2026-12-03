import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTripInput } from '../server/trip/tripPlanner';

// OWNER 3 Dec: "number of person, flight destination daalne ka v option do aur wo optional hona chaiye".
// Both are optional: a blank request keeps the old default, and a count becomes the label the PDF prints.

test('trip input: people and departure city are optional', () => {
  const bare = normalizeTripInput({ destination: 'Goa', days: 4 });
  assert.ok(bare);
  assert.equal(bare!.travellers, '2 Adults', 'blank stays on the old default');
  assert.equal(bare!.origin, '', 'no departure city unless one is given');
});

test('trip input: a people count becomes the label the budget and PDF read', () => {
  assert.equal(normalizeTripInput({ destination: 'Goa', days: 4, travellers: 4 })!.travellers, '4 Adults');
  assert.equal(normalizeTripInput({ destination: 'Goa', days: 4, travellers: 1 })!.travellers, '1 Adult');
  assert.equal(normalizeTripInput({ destination: 'Goa', days: 4, people: '6' })!.travellers, '6 Adults');
  // A label typed by a client is kept as-is, and the count is clamped to something sane.
  assert.equal(normalizeTripInput({ destination: 'Goa', days: 4, travellers: '3 Adults, 1 child' })!.travellers, '3 Adults, 1 child');
  assert.equal(normalizeTripInput({ destination: 'Goa', days: 4, travellers: 99 })!.travellers, '12 Adults');
});

test('trip input: the departure city is carried for the flight row', () => {
  assert.equal(normalizeTripInput({ destination: 'Goa', days: 4, origin: 'Indore' })!.origin, 'Indore');
  assert.equal(normalizeTripInput({ destination: 'Goa', days: 4, from: 'Bhopal' })!.origin, 'Bhopal');
});
