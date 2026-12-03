import test from 'node:test';
import assert from 'node:assert/strict';
import { readConversation, unknownReply } from '../server/lens/conversationBrain';

const now = new Date('2026-12-03T09:30:00+05:30');

/**
 * OWNER 3 Dec: "iss ai ko gemini jaisa bna do ... hi how are you ya koi v aise question jo abhi gemini answer krta ye
 * kre". Small talk is answered by our own layer; anything carrying a product/route/price stays a real search.
 */
test('greetings and small talk are answered, in Hinglish too', () => {
  for (const q of ['hi', 'hello', 'hey', 'namaste', 'hii']) {
    const t = readConversation(q, { now });
    assert.equal(t.kind, 'greeting', q);
    assert.ok((t.reply || '').length > 20, q);
  }
  assert.equal(readConversation('how are you', { now }).kind, 'howareyou');
  assert.equal(readConversation('kaise ho bhai', { now }).kind, 'howareyou');
  assert.equal(readConversation('kya haal hai', { now }).kind, 'howareyou');
  assert.equal(readConversation('thanks', { now }).kind, 'thanks');
  assert.equal(readConversation('shukriya bhai', { now }).kind, 'thanks');
  assert.equal(readConversation('bye', { now }).kind, 'bye');
});

test('identity, capability and language questions answer for itself', () => {
  assert.equal(readConversation('who are you', { now }).kind, 'identity');
  assert.equal(readConversation('tum kaun ho', { now }).kind, 'identity');
  assert.equal(readConversation('what can you do', { now }).kind, 'capability');
  assert.equal(readConversation('kya kya kar sakte ho', { now }).kind, 'capability');
  assert.equal(readConversation('kaunsi language bolte ho', { now }).kind, 'language');
});

test('time, date and arithmetic are computed, never guessed', () => {
  const t = readConversation('abhi kitne baje hain', { now });
  assert.equal(t.kind, 'time');
  assert.match(String(t.reply), /IST/);

  assert.deepEqual(readConversation('2+2', { now }).value, 4);
  assert.deepEqual(readConversation('15 * 4', { now }).value, 60);
  assert.deepEqual(readConversation('10% of 500', { now }).value, 50);
  assert.deepEqual(readConversation('500 ka 10 percent', { now }).value, 50);
  assert.deepEqual(readConversation('100 / 4', { now }).value, 25);
});

test('every Try1Second fact answers from the domain knowledge', () => {
  for (const q of ['what is try1second', 'try1second kya hai', 'is it free', 'free hai kya', 'price verified kaise hota hai', 'which sites do you compare', 'kaunse apps', 'how do you make money', 'contact']) {
    const t = readConversation(q, { now });
    assert.ok(['domain', 'capability', 'learned'].includes(t.kind), `${q} -> ${t.kind}`);
    assert.ok((t.reply || '').length > 30, q);
  }
});

test('a real search is never shadowed by small talk', () => {
  for (const q of ['hi, hotels in goa', 'hello 20kg aata chahiye', 'thanks, ab flight delhi mumbai ka rate', 'kaise ho, 10 kg atta ka price']) {
    assert.equal(readConversation(q, { now }).kind, 'search', q);
  }
  for (const q of ['hotels in goa', 'delhi se mumbai flight kal', '10 kg atta', 'biryani near me', 'personal loan 3 lakh']) {
    assert.equal(readConversation(q, { now }).kind, 'search', q);
  }
});

test('an unknown question is honest and useful, never invented', () => {
  const t = readConversation('what is the capital of australia', { now });
  assert.equal(t.kind, 'unknown');
  assert.equal(t.unknown, true);
  const reply = unknownReply('what is the capital of australia');
  assert.ok(!/canberra/i.test(reply), 'must not invent the fact');
  assert.match(reply, /sabse sasta|flight|grocery/i, 'offers what it can actually do');
});

test('a taught answer wins over the fallback', () => {
  const t = readConversation('what is the capital of australia', {
    now,
    learned: [{ question: 'what is the capital of australia', answer: 'Canberra.' }],
  });
  assert.equal(t.kind, 'learned');
  assert.equal(t.reply, 'Canberra.');
});
