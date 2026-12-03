/**
 * CONVERSATION BRAIN (owner 3 Dec: "iss ai ko gemini jaisa bna do ... hi how are you ya koi v aise question jo abhi
 * gemini answer krta ye kre with iska khud ka ek aisa system batao jiss se ye learn kr ke khud ko devlop krta rahe").
 *
 * WHAT THIS IS, HONESTLY: a deterministic dialogue layer, not a large language model. It answers the kinds of things a
 * person actually types at an assistant - a greeting, "kaise ho", who are you, what can you do, thanks, bye, the time,
 * simple arithmetic, and every question ABOUT Try1Second itself (free hai? paise lagte hain? kaunse sites? price
 * verified kaise?) - in English and Hinglish, instantly, with no key and no network call.
 *
 * WHAT IT IS NOT: it does not pretend to know the world. A question outside its knowledge (a capital city, a news
 * event, an opinion) gets an honest, useful answer instead of an invented fact: say plainly that it cannot look that
 * up, then offer what it CAN do, and log the question so the brain can be taught it (see brainLearning.ts).
 *
 * THE RULE THAT PROTECTS THE PRODUCT: this layer never answers a shopping/travel question from its own head. The
 * moment a vertical, a product word, a price, a route, a quantity or a date is present, the turn is 'search' and the
 * real metasearch pipeline answers with live rows. Small talk can never shadow a real search.
 *
 * Nothing here invents a price, seller or URL. Prices only ever come from the pipeline.
 */
import { readQuestion } from './ownBrain';

export type ConversationKind =
  | 'greeting' | 'howareyou' | 'thanks' | 'bye' | 'identity' | 'capability' | 'language'
  | 'time' | 'math' | 'domain' | 'learned' | 'unknown' | 'search';

export interface LearnedAnswer {
  question: string;
  answer: string;
}

export interface ConversationTurn {
  kind: ConversationKind;
  /** The reply to show. Absent for 'search' (the pipeline answers) and for 'unknown' (the caller decides). */
  reply?: string;
  /** Set for 'unknown' so the caller can log it for the learning loop. */
  unknown?: boolean;
  /** For 'math': the computed number, so the caller can format it with the user's own currency if it wants. */
  value?: number;
}

const norm = (s: string): string =>
  String(s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s%+*/().-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const words = (s: string): string[] => norm(s).split(' ').filter(Boolean);

/** Try1Second's own facts. Written once here, so every client says the same thing. */
const DOMAIN: Array<{ re: RegExp; reply: string }> = [
  {
    re: /\b(what is try1second|try1second kya (?:hai|h)|kya hai try1second|about try1second)\b/,
    reply: 'Try1Second is India\'s multi-vertical metasearch: one question and it checks flights, hotels, buses, 10-minute grocery, food delivery, movies, cabs, shopping and more, then shows the lowest live price with the seller named. It does not sell anything itself, so it has no reason to push one shop.',
  },
  {
    re: /\b(is it free|free hai|kitna paisa|paise lagte|charge|fees|subscription)\b/,
    reply: 'It is free for you. Try1Second earns a small affiliate commission from the seller when you buy through a link, and the price you pay stays the seller\'s own price. No markup, no subscription, no card details taken here.',
  },
  {
    re: /\b(how do you (?:get|verify) (?:the )?price|price verified|bharosa|trust|accurate|sahi price)\b/,
    reply: 'Every price is read live from the seller\'s own page or feed, then labelled: live-verified when it was just fetched, last-verified with the time when it came from our catalogue. If a price cannot be verified you will see the card say so instead of a guessed number.',
  },
  {
    re: /\b(which (?:sites|sellers|apps)|kaunse (?:sites|apps)|partners)\b/,
    reply: 'It compares the big marketplaces and specialists per vertical, for example Amazon, Flipkart, JioMart, Blinkit, Zepto, Swiggy Instamart, BigBasket, Swiggy, Zomato, MakeMyTrip, Goibibo, Booking.com, Agoda, OYO, Cleartrip, EaseMyTrip, Ixigo, Yatra, RedBus, AbhiBus, IRCTC partners, PVR and INOX for shows, plus Ola, Uber and Rapido for rides. The exact set for your question is named under every answer.',
  },
  {
    re: /\b(app|download|android|ios|play store)\b.*\b(try1second|app)\b|\b(try1second app|app kaha se)\b/,
    reply: 'The Android app is on the Play Store as Try1Second, and the same engine runs at try1second.com. Both show the same prices from the same pipeline.',
  },
  {
    re: /\b(how do you (?:make|earn) money|business model|commission)\b/,
    reply: 'Only affiliate commission from the seller when you buy through a Try1Second link, plus display ads that never sit on top of a price. Nothing is sponsored into the cheapest line: the order is decided by the effective price after fees.',
  },
  {
    re: /\b(contact|support|help chahiye|complaint|email)\b/,
    reply: 'You can reach the team from the Contact link in the footer of try1second.com, or reply here with the question and the seller you were looking at.',
  },
  {
    re: /\b(data|privacy|safe|safe hai)\b/,
    reply: 'No card details are ever taken here, and the click tracking stores no email, phone, IP or user agent. Your location is used only to pick the nearest dark store or cinema for the search you just ran.',
  },
];

const GREETING = /^(?:hi+|hello+|hey+|helo|hii|namaste|namaskar|salaam|ram ram|good (?:morning|afternoon|evening|night)|gm|gn)\b/;
const HOW_ARE_YOU = /\b(?:how are you|how r u|how do you do|kaise ho|kaisi ho|kaise hain|kya haal|haal chaal|sab badhiya|sab theek)\b/;
const THANKS = /\b(?:thank you|thanks|thnx|thx|shukriya|dhanyavad|dhanyawad|bohot dhanyavad)\b/;
const BYE = /\b(?:bye|goodbye|good bye|alvida|see you|chalo bye|ok bye|milte hai)\b/;
const IDENTITY = /\b(?:who are you|what are you|your name|tum kaun|tum kon|aap kaun|tumhara naam|aapka naam|tumhe kisne banaya)\b/;
const CAPABILITY = /\b(?:what can you do|what do you do|kya kar sakte|kya kya kar sakte|kya kar skte|tumse kya|features|madad kar sakte|help me)\b/;
const LANGUAGE = /\b(?:hindi|english|hinglish)\b.*\b(?:bol|speak|samajh|samajhte|aata)\b|\b(?:kaunsi language|which language)\b/;
const TIME_Q = /\b(?:what(?:'s| is)? the time|time kya|kitne baje|abhi kitna time|aaj ki (?:date|tareekh)|today'?s date|date kya hai|kya din hai)\b/;

/** A pure arithmetic question: "2+2", "15 * 4", "10% of 500", "500 ka 10 percent". */
function readMath(text: string): number | null {
  const t = norm(text);
  const pctOf = t.match(/^(\d+(?:\.\d+)?)\s*(?:%|percent|pratishat)\s*(?:of|ka)\s*(\d+(?:\.\d+)?)$/)
    || t.match(/^(\d+(?:\.\d+)?)\s*(?:ka|of)\s*(\d+(?:\.\d+)?)\s*(?:%|percent|pratishat)$/);
  if (pctOf) {
    const p = Number(pctOf[1]);
    const base = Number(pctOf[2]);
    return Math.round(((p / 100) * base) * 100) / 100;
  }
  const plain = t.replace(/\s+/g, '');
  if (!/^[-+*/().\d]+$/.test(plain) || !/[-+*/]/.test(plain)) return null;
  // Tiny shunting-yard: no eval, no code execution, only + - * / and brackets.
  try {
    const tokens = plain.match(/\d+(?:\.\d+)?|[-+*/()]/g) || [];
    const out: number[] = [];
    const ops: string[] = [];
    const prec: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2 };
    const apply = () => {
      const op = ops.pop()!;
      const b = out.pop()!;
      const a = out.pop()!;
      out.push(op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : b === 0 ? NaN : a / b);
    };
    for (const tk of tokens) {
      if (/^\d/.test(tk)) out.push(Number(tk));
      else if (tk === '(') ops.push(tk);
      else if (tk === ')') { while (ops.length && ops[ops.length - 1] !== '(') apply(); ops.pop(); }
      else { while (ops.length && prec[ops[ops.length - 1]] >= prec[tk]) apply(); ops.push(tk); }
    }
    while (ops.length) apply();
    const v = out.pop();
    return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null;
  } catch {
    return null;
  }
}

function money(n: number): string {
  return `₹${n.toLocaleString('en-IN')}`;
}

/** Does the question carry anything that belongs to the search pipeline? If yes, never small talk. */
function looksLikeSearch(text: string, brain = readQuestion(text)): boolean {
  if (brain.vertical) return true;
  if (brain.route || brain.budget || brain.quantity || brain.pincode || brain.passengers) return true;
  return /\b(?:price|rate|fare|ticket|deal|offer|coupon|discount|sasta|sasti|sabse|cheap|buy|kharid|order|book|booking|hotel|flight|bus|train|movie|show|grocery|atta|rice|chawal|loan|insurance|credit card|near me|ke paas)\b/.test(norm(text));
}

/**
 * Read one turn. 'search' means: hand it to the real pipeline (never answer from here).
 */
export function readConversation(raw: string, opts: { learned?: LearnedAnswer[]; now?: Date } = {}): ConversationTurn {
  const text = String(raw || '').slice(0, 400);
  const t = norm(text);
  const n = words(text).length;
  if (!t) return { kind: 'unknown', unknown: true };

  const now = opts.now || new Date();

  const brain = readQuestion(text);

  // A fact ABOUT Try1Second is answered here even when it contains the word "price" ("price verified kaise hota
  // hai"), but only while nothing in the sentence actually asks for a search (no vertical, route, size, budget).
  const asksForFacts = !brain.vertical && !brain.route && !brain.quantity && !brain.budget;
  if (asksForFacts) {
    for (const d of DOMAIN) {
      if (d.re.test(t)) return { kind: 'domain', reply: d.reply };
    }
  }

  // A real question is never small talk, however polite it is ("hi, hotels in goa").
  if (looksLikeSearch(text, brain)) return { kind: 'search' };

  const math = readMath(text);
  if (math !== null) {
    const hasPct = /%|percent|pratishat/.test(t);
    return {
      kind: 'math',
      value: math,
      reply: hasPct ? `${money(math)}.` : `${math.toLocaleString('en-IN')}.`,
    };
  }

  if (TIME_Q.test(t)) {
    const time = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
    const date = now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
    return { kind: 'time', reply: `It is ${time} IST, ${date}.` };
  }

  // A taught answer (from the learning loop) beats the generic fallback, but never a live search.
  for (const l of opts.learned || []) {
    const lq = norm(l.question);
    if (!lq) continue;
    if (t === lq || (lq.length >= 6 && t.includes(lq)) || (t.length >= 6 && lq.includes(t))) {
      return { kind: 'learned', reply: l.answer };
    }
  }

  if (HOW_ARE_YOU.test(t)) {
    return {
      kind: 'howareyou',
      reply: 'Main badhiya hoon, poochhne ke liye shukriya. Aap batao, kya dhoondh rahe ho aaj: koi fare, hotel, grocery ka rate, ya picture?',
    };
  }
  if (GREETING.test(t) && n <= 4) {
    return {
      kind: 'greeting',
      reply: 'Namaste. Batao kya chahiye: flight ya bus ka fare, hotel, 10-minute grocery, khaana, movie show, ya koi shopping product. Main live price nikaal deta hoon.',
    };
  }
  if (THANKS.test(t) && n <= 6) return { kind: 'thanks', reply: 'Koi baat nahi. Kuch aur chahiye to bata dena.' };
  if (BYE.test(t) && n <= 6) return { kind: 'bye', reply: 'Theek hai, phir milte hain. Price check karna ho to yaad rakhna, Try1Second ek sawaal me nikaal deta hai.' };
  if (IDENTITY.test(t)) {
    return {
      kind: 'identity',
      reply: 'Main Try1Second ka apna assistant hoon, koi bahar ka model nahi. Main aapke sawaal ko padh kar sahi vertical chunta hoon aur usi waqt sellers se live price laata hoon, taaki aapko sabse sasta rate ek jagah mile.',
    };
  }
  if (CAPABILITY.test(t)) {
    return {
      kind: 'capability',
      reply: 'Main ye kar sakta hoon: (1) kisi bhi product ka sabse sasta live price, (2) flight, bus aur hotel ka fare date ke saath, (3) 10-minute grocery aur food delivery ka comparison, (4) movie shows aur nearby places, (5) loan, insurance, credit card aur account options, (6) aapke pichhle sawaal ka context yaad rakh kar aage ka jawab. Bas sawaal normal Hindi, English ya Hinglish me likho.',
    };
  }
  if (LANGUAGE.test(t)) {
    return {
      kind: 'language',
      reply: 'Hindi, English aur Hinglish, teeno samajhta hoon, aur Devanagari me likha sawaal bhi padh leta hoon. Jawab usi bhasha me deta hoon jisme aapne poocha.',
    };
  }

  return { kind: 'unknown', unknown: true };
}

/**
 * The honest fallback. It never claims to know a fact it does not have, never invents one, and always leaves the user
 * with a next step they can actually take.
 */
export function unknownReply(raw: string): string {
  const q = String(raw || '').trim().slice(0, 80);
  return `Ye sawaal mere paas verify karke rakhne ke liye nahi hai, is liye main andaaza nahi lagaunga${q ? ` ("${q}")` : ''}. `
    + 'Jo main pakka kar sakta hoon: kisi product ka sabse sasta live price, flight/bus/hotel ka fare, grocery aur food comparison, movie shows, nearby places, loan/insurance/credit card options. '
    + 'Wahi poochho, ya Try1Second ke baare me kuch bhi poochho (free hai ya nahi, kaunse sites se compare karta hai, price kaise verify hota hai).';
}
