import test from 'node:test';
import assert from 'node:assert/strict';
import { readQuestion, readBudget, readRoute, isNearMe, toEngineVertical, refineParsedQuery } from '../server/lens/ownBrain';
import { aiRouteQuestion, mergeAiIntent } from '../server/lens/assistantAi';
import { aiAssistedUnderstanding, understandQuery } from '../server/query/queryUnderstanding';
import { interpretAssistantQuestion } from '../server/lens/assistantIntent';

/**
 * OWNER 3 Dec: "apna engine likhta hoon — ownBrain.ts — jo Gemini ki jagah sawaal khud padhega."
 * The reader must place real Hinglish questions with no hosted model, and must stay honest when the words
 * justify nothing.
 */
const now = new Date('2026-12-03T10:00:00+05:30');

test('route + date + transport: "bhai kal indore se bhopal bus chahiye"', () => {
  const r = readQuestion('bhai kal indore se bhopal bus chahiye', now);
  assert.equal(r.vertical, 'bus');
  assert.deepEqual(r.route, { from: 'Indore', to: 'Bhopal' });
  assert.equal(r.query, 'Indore to Bhopal');
  assert.equal(r.date, '2026-12-04');
});

test('hotels with a city and no date: "goa me sasta hotel 2 nights"', () => {
  const r = readQuestion('goa me sasta hotel 2 nights', now);
  assert.equal(r.vertical, 'hotels');
  assert.equal(r.city, 'Goa');
});

test('movies today in a city: "aaj konsi movie chal rahi hai indore me"', () => {
  const r = readQuestion('aaj konsi movie chal rahi hai indore me', now);
  assert.equal(r.vertical, 'movies');
  assert.equal(r.city, 'Indore');
  assert.equal(r.date, '2026-12-03');
});

test('measured quantity is preserved exactly: "10 kg atta ka rate"', () => {
  const r = readQuestion('10 kg atta ka rate', now);
  assert.equal(r.vertical, 'grocery');
  assert.equal(r.quantity?.label, '10 kg');
  assert.match(r.query, /^10 kg atta/);
});

test('budget in both word orders and Indian units', () => {
  assert.equal(readBudget('hotels under 3000 in goa'), 3000);
  assert.equal(readBudget('hotel 3000 se kam'), 3000);
  assert.equal(readBudget('mujhe personal loan 3 lakh chahiye'), 300000);
  assert.equal(readBudget('goa hotel 5 hazaar se kam'), 5000);
  assert.equal(readBudget('biryani'), undefined);
  const loan = readQuestion('mujhe personal loan 3 lakh chahiye', now);
  assert.equal(loan.vertical, 'loans');
  assert.equal(loan.budget, 300000);
});

test('a route is never read out of a date or a budget', () => {
  // the date word must not leak into the place, but the route itself is real
  assert.deepEqual(readRoute('kal indore se bhopal bus'), { from: 'Indore', to: 'Bhopal' });
  assert.deepEqual(readRoute('indore se bhopal bus'), { from: 'Indore', to: 'Bhopal' });
  const r = readQuestion('2 log ke liye goa hotel 5 hazaar se kam', now);
  assert.equal(r.route, undefined);
  assert.equal(r.passengers, 2);
  assert.equal(r.budget, 5000);
});

test('nothing is invented when the words justify nothing', () => {
  assert.equal(readQuestion('hello', now).vertical, null);
  assert.equal(readQuestion('hmm', now).vertical, null);
  assert.equal(readQuestion('   ', now).vertical, null);
});

test('a bare city pair is a journey question, flights by default', () => {
  const r = readQuestion('delhi se mumbai', now);
  assert.equal(r.vertical, 'flights');
  assert.equal(r.query, 'Delhi to Mumbai');
});

test('Hindi script is read, not guessed', () => {
  const r = readQuestion('दिल्ली से मुंबई फ्लाइट', now);
  assert.equal(r.vertical, 'flights');
  assert.deepEqual(r.route, { from: 'Delhi', to: 'Mumbai' });
});

test('shop names decide the shelf', () => {
  assert.equal(readQuestion('blinkit pe milk chahiye', now).vertical, 'grocery');
  assert.equal(readQuestion('pvr me show kab hai', now).vertical, 'movies');
  assert.equal(readQuestion('ola book karo airport ke liye', now).vertical, 'cab');
  assert.equal(readQuestion('swiggy se biryani', now).vertical, 'food');
});

test('near me is a location intent, not a search word', () => {
  assert.equal(isNearMe('biryani near me'), true);
  assert.equal(isNearMe('biryani in indore'), false);
  const r = readQuestion('biryani near me', now);
  assert.equal(r.nearMe, true);
  assert.equal(r.query, 'biryani');
});

test('the engine vertical maps to the engine names', () => {
  assert.equal(toEngineVertical('account'), 'banking');
  assert.equal(toEngineVertical('hotels'), 'hotels');
  assert.equal(toEngineVertical(null), null);
});

test('the assistant routes with the own engine and needs no key', async () => {
  delete process.env.GEMINI_API_KEY;
  const ai = await aiRouteQuestion('bhai kal indore se bhopal bus chahiye');
  assert.ok(ai, 'the own engine must answer without any key');
  assert.equal(ai!.vertical, 'bus');
  assert.equal(ai!.query, 'Indore to Bhopal');
  assert.equal(ai!.date, '2026-12-04');
  assert.equal(await aiRouteQuestion('hello'), null, 'no guess for a greeting');
});

test('merging the own engine never overrides a confident deterministic read', () => {
  const base = interpretAssistantQuestion('hotels in goa');
  const merged = mergeAiIntent(base, { vertical: 'flights', query: 'Mumbai to Delhi' });
  assert.equal(merged.vertical, base.vertical);
  assert.equal(merged.query, base.query);
});

test('query understanding is refined, never overwritten', async () => {
  const parsed = understandQuery('bhai kal indore se bhopal bus chahiye');
  const refined = await aiAssistedUnderstanding(parsed);
  assert.equal(refined.vertical, parsed.vertical || refined.vertical);
  assert.equal(refined.rawQuery, parsed.rawQuery);
  // an existing city is kept as the parser read it
  const withCity = understandQuery('hotels in mumbai');
  const kept = refineParsedQuery(withCity);
  assert.equal(kept.location.city, withCity.location.city);
});
