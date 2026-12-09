import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeCatalogueRows } from '../server/search/searchOrchestrator';

const row = (provider: string, price: number) => ({ provider, primaryPrice: price, title: `${provider} hotel` });

test('a seller the sweep missed is added from the catalogue, once', () => {
  const live = [row('Ixigo', 2100), row('OYO', 1800)];
  const cat = [row('Agoda', 2500), row('Airbnb', 3200), row('Ixigo', 2050)];
  const out = mergeCatalogueRows(live, cat);

  assert.equal(out.added, 2, 'only the two missing sellers are added');
  assert.deepEqual(out.rows.map((r: any) => r.provider), ['Ixigo', 'OYO', 'Agoda', 'Airbnb']);
  assert.equal(out.rows[0].primaryPrice, 2100, 'the live row for a seller is never replaced by the catalogue one');
});

test('seller names differing only in case or punctuation are the same seller', () => {
  const live = [row('EaseMyTrip', 5000)];
  const cat = [row('easemytrip ', 4900), row('Ease My Trip', 4800)];
  const out = mergeCatalogueRows(live, cat);
  assert.equal(out.added, 0, 'no duplicate card for the same seller');
  assert.equal(out.rows.length, 1);
});

test('the whole catalogue set joins when the sweep came back empty', () => {
  const out = mergeCatalogueRows([], [row('Agoda', 2500), row('Booking.com', 2600), row('Hotels.com', 2700)]);
  assert.equal(out.added, 3);
  assert.equal(out.rows.length, 3, 'all sellers appear together instead of one at a time');
});

test('a catalogue row with no seller name is not added', () => {
  const out = mergeCatalogueRows([row('Ixigo', 2100)], [{ title: 'nameless row' } as any]);
  assert.equal(out.added, 0, 'an unidentified seller would be a duplicate-looking ghost card');
});

test('two catalogue rows for the same seller collapse to one', () => {
  const out = mergeCatalogueRows([], [row('Agoda', 2500), row('Agoda', 2600)]);
  assert.equal(out.added, 1);
  assert.equal(out.rows.length, 1);
});
