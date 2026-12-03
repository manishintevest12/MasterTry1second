import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeAssistantAnswer } from '../server/lens/assistantAnswer';
import { parseRequestedQuantity } from '../server/lens/quantityIntent';

/**
 * OWNER 3 Dec ("ni aa raha result", screenshot of "20kg aata" answered with
 * "No live grocery result ... the engine is still scanning"):
 *
 * The server said "still scanning" because the first pass was cold, while the very next call returns priced rows.
 * Two guarantees must hold now:
 *   1. a zero-row answer while the engine is still scanning keeps the honest "still scanning" tail (never a bare
 *      "no results"), so the client knows to follow up;
 *   2. the moment real rows exist, the answer carries them — and an unavailable exact pack still yields labelled
 *      alternatives instead of nothing.
 */
test('a still-scanning zero-row answer tells the client it will follow up', () => {
  const out = shapeAssistantAnswer('grocery', '20kg atta', [], { pending: true });
  assert.equal(out.count, 0);
  assert.match(out.reply, /still scanning/i);
  assert.match(out.reply, /20kg atta/);
});

test('a settled zero-row answer gives real guidance instead of a dead end', () => {
  const out = shapeAssistantAnswer('grocery', '20kg atta', [], { pending: false, honestNotice: 'Try a nearby city.' });
  assert.equal(out.count, 0);
  assert.doesNotMatch(out.reply, /still scanning/i);
  assert.ok(out.reply.length > 20, 'never a bare "no results"');
});

test('real rows are never reported as "no live result"', () => {
  const rows = [
    { title: 'Whole Farm Chakki Atta (5 kg)', provider: 'Blinkit', price: 201, priceAvailable: true },
    { title: 'Aashirvaad Atta (10 kg)', provider: 'Swiggy Instamart', price: 420, priceAvailable: true },
  ] as any;
  const out = shapeAssistantAnswer('grocery', '20kg atta', rows, {
    pending: false,
    requestedQuantity: parseRequestedQuantity('20kg'),
  });
  assert.ok(out.count > 0, 'priced rows must come back');
  assert.doesNotMatch(out.reply, /No live grocery result/i);
});
