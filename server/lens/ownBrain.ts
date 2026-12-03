/**
 * OWN BRAIN (owner 3 Dec: "Ab apna engine likhta hoon — ownBrain.ts — jo Gemini ki jagah sawaal khud padhega").
 *
 * The question reader for Try1Second, with no hosted model anywhere. It reads the words a person actually types —
 * Hinglish, Devanagari/Tamil in Latin letters, typos, "aaj/kal/parso", "se"/"to" routes, "10 kg", "near me",
 * "3 lakh", "under 3000" and "3000 se kam" — and returns SEARCH PARAMETERS only.
 *
 * What it will never do: invent a price, a seller, a stock state or a URL. It does not answer the question, it does
 * not summarise anything, and when the words do not justify a category it returns `vertical: null` instead of
 * guessing ("hello" is not a flight search).
 *
 * Structure of a read, in order (cheap → specific):
 *   1. normalize   — transliterate, repair one-edit typos, lift the budget out (questionNormalizer)
 *   2. structure   — route pair, quantity, "near me", pincode, passengers, spoken date, budget in both word orders
 *   3. category    — an explicitly typed vertical/shop/product word, then the grocery-vs-food lexicon
 *   4. verdict     — a vertical only when something justified it; `evidence` says what did
 *
 * Everything here is pure and synchronous: no network, no key, no outage. ~1-10 ms.
 */
import type { ParsedQuery, VerticalId } from '../types';
import { ALL_VERTICALS } from '../types';
import { normalizeAssistantQuestion, findPlaces, repairPlace } from './questionNormalizer';
import { parseRequestedQuantity, type Quantity } from './quantityIntent';
import { detectCategoryVertical } from './verticalLexicon';
import { parseSpokenDate } from './assistantIntent';

/** The shelves the chat can route to (the UI's names, which differ from the engine's for banking). */
export type BrainVertical =
  | 'flights' | 'hotels' | 'bus' | 'ecommerce' | 'grocery' | 'food'
  | 'movies' | 'loans' | 'insurance' | 'cab' | 'creditcards' | 'account';

export interface BrainRoute {
  vertical: BrainVertical | null;
  query: string;
  city?: string;
  date?: string;
  budget?: number;
  quantity?: Quantity;
  route?: { from: string; to: string };
  pincode?: string;
  passengers?: number;
  nearMe?: boolean;
  repaired?: string[];
  evidence: string[];
}

/** Shop/app names are themselves a category decision: people say the app, not the vertical. */
const SHOP_VERTICAL: Array<{ re: RegExp; vertical: BrainVertical }> = [
  { re: /\b(blinkit|zepto|instamart|dunzo|bigbasket|jiomart|dmart|reliance\s*fresh|licious|country\s*delight)\b/i, vertical: 'grocery' },
  { re: /\b(swiggy|zomato|eatsure|faasos|dominos|domino's|kfc|mcdonald'?s|burger\s*king)\b/i, vertical: 'food' },
  { re: /\b(pvr|inox|bookmyshow|book\s*my\s*show|cinepolis|miraj|cinema)\b/i, vertical: 'movies' },
  { re: /\b(ola|uber|rapido|namma\s*yatri|blusmart|meru|cab\s*service)\b/i, vertical: 'cab' },
  { re: /\b(irctc|redbus|abhibus|paytm\s*bus)\b/i, vertical: 'bus' },
  { re: /\b(make\s*my\s*trip|makemytrip|goibibo|ixigo|yatra|cleartrip|easemytrip|skyscanner|kayak)\b/i, vertical: 'flights' },
  { re: /\b(booking\.?com|agoda|airbnb|oyo|taj|marriott|novotel)\b/i, vertical: 'hotels' },
  { re: /\b(cred|policybazaar|bankbazaar|paisabazaar|acko|digit\s*insurance)\b/i, vertical: 'creditcards' },
  { re: /\b(amazon|flipkart|myntra|meesho|ajio|nykaa|tata\s*cliq|snapdeal)\b/i, vertical: 'ecommerce' },
];

/** Words that ARE the shelf. An explicit word always outranks a guess. */
const VERTICAL_WORDS: Array<{ re: RegExp; vertical: BrainVertical }> = [
  { re: /\b(flight|flights|airfare|air\s*ticket|plane\s*ticket|udaan|hawai\s*jahaz)\b/i, vertical: 'flights' },
  { re: /\b(hotel|hotels|stay|stays|room|rooms|resort|resorts|homestay|guest\s*house|check\s*-?\s*in)\b/i, vertical: 'hotels' },
  { re: /\b(bus|buses|volvo|sleeper\s*bus|ac\s*bus)\b/i, vertical: 'bus' },
  { re: /\b(cab|cabs|taxi|ola|uber|auto\s*rickshaw|drop\s*me|airport\s*drop)\b/i, vertical: 'cab' },
  { re: /\b(movie|movies|film|films|show|shows|showtime|ticket\s*for\s*movie)\b/i, vertical: 'movies' },
  { re: /\b(loan|loans|personal\s*loan|home\s*loan|car\s*loan|emi)\b/i, vertical: 'loans' },
  { re: /\b(insurance|policy|policies|health\s*cover|term\s*plan|premium)\b/i, vertical: 'insurance' },
  { re: /\b(credit\s*card|credit\s*cards|cc\s*offer)\b/i, vertical: 'creditcards' },
  { re: /\b(savings\s*account|bank\s*account|current\s*account|fixed\s*deposit|fd\s*rate|account)\b/i, vertical: 'account' },
  { re: /\b(grocery|groceries|kirana|ration|atta|aata|milk|doodh|bread|eggs|anda|oil|tel|rice|chawal|sugar|cheeni|dal|daal|salt|namak)\b/i, vertical: 'grocery' },
  { re: /\b(biryani|pizza|burger|momos|noodles|thali|paneer|chicken|food|restaurant|khana|khaana|delivery)\b/i, vertical: 'food' },
  { re: /\b(product|products|shopping|buy|price\s*compare|online)\b/i, vertical: 'ecommerce' },
];

/** Budget markers in both word orders: "under 3000", "3000 se kam", "budget 5k", "max 2000", "₹2500 tak". */
const BUDGET_BEFORE = /\b(?:under|below|less\s*than|upto|up\s*to|max|maximum|within|budget(?:\s*is)?|kam\s*se\s*kam)\s*(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d+)?)\s*(k|hazaar|hazar|thousand|lakh|lac|lakhs|cr|crore)?\b/i;
const BUDGET_AFTER = /\b(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d+)?)\s*(k|hazaar|hazar|thousand|lakh|lac|lakhs|cr|crore)?\s*(?:se\s*kam|se\s*neeche|ke\s*andar|tak|max|budget|under)\b/i;

function multiplier(unit?: string): number {
  const u = String(unit || '').toLowerCase();
  if (!u) return 1;
  if (u === 'k' || u === 'hazaar' || u === 'hazar' || u === 'thousand') return 1_000;
  if (u === 'lakh' || u === 'lac' || u === 'lakhs') return 100_000;
  if (u === 'cr' || u === 'crore') return 10_000_000;
  return 1;
}

/** Read a rupee budget from either word order. Returns undefined when the question never said one. */
export function readBudget(text: string): number | undefined {
  for (const re of [BUDGET_BEFORE, BUDGET_AFTER]) {
    const m = text.match(re);
    if (m) {
      const n = Number(String(m[1]).replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0) {
        const value = Math.round(n * multiplier(m[2]));
        if (value >= 1 && value <= 100_000_000) return value;
      }
    }
  }
  // "5 lakh ka loan" / "2 hazaar me hotel" — a bare scaled number is a budget only when a unit says so.
  const scaled = text.match(/\b([\d,]+(?:\.\d+)?)\s*(k|hazaar|hazar|lakh|lac|lakhs|cr|crore)\b/i);
  if (scaled) {
    const n = Number(String(scaled[1]).replace(/,/g, ''));
    const value = Math.round(n * multiplier(scaled[2]));
    if (Number.isFinite(value) && value > 0 && value <= 100_000_000) return value;
  }
  return undefined;
}

/** "delhi se mumbai", "indore to bhopal", "pune -> nashik" → a real place pair (never a guess). */
/** Three-letter Indian cities that the place list skips (it ignores tokens under four letters). */
const SHORT_CITIES = new Set(['goa', 'leh', 'ram', 'taw']);

export function readRoute(text: string): { from: string; to: string } | undefined {
  const t = text.toLowerCase().replace(/[?.!,]/g, ' ');
  const m = t.match(/\b([a-z][a-z .]{1,24}?)\s+(?:to|se|→|->|from)\s+([a-z][a-z .]{1,24}?)(?=\s+(?:flight|flights|bus|buses|cab|taxi|train|ka|ki|ke|rate|price|fare|kal|aaj|tomorrow|today|on|for|chahiye|tak)\b|\s*$)/i);
  if (!m) return undefined;
  const tidy = (s: string) => s
    .replace(/\b(bhai|bhaiya|please|pls|mujhe|me|mein|mai|chahiye|chahie|ka|ki|ke|rate|price|fare|ticket|tickets|booking|book|karo|kar|do|dena|want|need|a|an|the|for|on)\b/g, ' ')
    // OWNER 3 Dec: politeness in front of a real question must not become a city ("thanks, ab delhi se mumbai"
    // was searched as "Thanks Ab Delhi to Mumbai").
    .replace(/\b(thanks|thank|thankyou|thnx|thx|shukriya|dhanyavad|dhanyawad|ab|abhi|aur|ok|okay|chalo|acha|accha|haan|ha|hmm|so|now|hi|hii|hello|hey|namaste|namaskar|salaam|bro)\b/g, ' ')
    // dates and budgets live in the same sentence and must never become a city ("kal indore se bhopal")
    .replace(/\b(aaj|ajj|kal|kall|parso|parson|tomorrow|today|tonight|day\s+after\s+tomorrow|subah|shaam|raat)\b/g, ' ')
    .replace(/\b(hazaar|hazar|hazar|thousand|lakh|lac|lakhs|crore|cr|k|kam|tak|andar|neeche|budget|under|below|max|upto)\b/g, ' ')
    .replace(/\b\d+\s*(?:g|kg|ml|l|pack|pcs|piece|pieces|nights?|days?|din|raat|log|people|persons?|passengers?)\b/g, ' ')
    .replace(/[\d,₹]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const from = tidy(m[1]);
  const to = tidy(m[2]);
  // A place is a word, not a number, a currency unit or a leftover budget word.
  const isPlace = (v: string) => v.length >= 2 && v.length <= 30 && !/\d/.test(v) && !/^(k|kg|g|l|ml|pcs|pack)$/i.test(v);
  if (!isPlace(from) || !isPlace(to)) return undefined;
  // OWNER 3 Dec: "kaunse sites se compare karte ho" was read as the route "Kaunse Sites -> Compare Karte Ho",
  // because Hindi "se" is both "from" and "by means of". A route needs at least ONE side to be a place we actually
  // know, so ordinary sentences can never invent a journey.
  const knownPlace = (v: string) => findPlaces(v).length > 0 || SHORT_CITIES.has(v.toLowerCase());
  if (!knownPlace(from) && !knownPlace(to)) return undefined;
  const title = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return { from: title(from), to: title(to) };
}

/** "near me", "paas me", "aas paas", "nazdeek" — a location intent, not a place name. */
export function isNearMe(text: string): boolean {
  return /\b(near\s*me|nearby|near\s*by|paas\s*me|paas|aas\s*paas|nazdeek|najdeek|around\s*me|mera\s*aas)\b/i.test(text);
}

function readPincode(text: string): string | undefined {
  const m = text.match(/\b(\d{6})\b/);
  return m ? m[1] : undefined;
}

function readPassengers(text: string): number | undefined {
  const m = text.match(/\b(\d{1,2})\s*(log|people|persons?|passengers?|adults?|pax|banda|bande|bachche|kids?)\b/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n <= 20 ? n : undefined;
}

function readIsoDate(text: string): string | undefined {
  const m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  return m ? m[0] : undefined;
}

/** Which shelf do these words justify? Null when they justify nothing. */
function readVertical(text: string, normalizedKeyword?: string): { vertical: BrainVertical | null; evidence: string[] } {
  const evidence: string[] = [];
  for (const { re, vertical } of VERTICAL_WORDS) {
    const hit = text.match(re);
    if (hit) return { vertical, evidence: [`word:${hit[0].toLowerCase()}`] };
  }
  for (const { re, vertical } of SHOP_VERTICAL) {
    const hit = text.match(re);
    if (hit) return { vertical, evidence: [`shop:${hit[0].toLowerCase()}`] };
  }
  // The grocery-vs-food lexicon knows dishes and pack sizes; it settles that one argument.
  const category = detectCategoryVertical(text);
  if (category) return { vertical: category, evidence: [`lexicon:${category}`] };
  const keyword = String(normalizedKeyword || '') as BrainVertical;
  if (keyword && ['flights', 'hotels', 'bus', 'ecommerce', 'grocery', 'food', 'movies', 'loans', 'insurance', 'cab', 'creditcards', 'account'].includes(keyword)) {
    return { vertical: keyword, evidence: [`normalizer:${keyword}`] };
  }
  return { vertical: null, evidence };
}

/**
 * Read one question. The single entry point every caller uses — pure, fast, and honest about what it could not read.
 */
export function readQuestion(raw: string, now: Date = new Date()): BrainRoute {
  const original = String(raw || '').trim().slice(0, 300);
  if (original.replace(/\s/g, '').length < 2) {
    return { vertical: null, query: '', evidence: ['too-short'] };
  }
  // 1. NORMALIZE — transliterate, repair, lift out what the keywords must not see.
  const norm = normalizeAssistantQuestion(original);
  const text = norm.text || original;
  const evidence: string[] = [];
  if (norm.transliterated) evidence.push('transliterated');
  const repaired = (norm.repaired || []).slice(0, 6);
  if (repaired.length) evidence.push(`repaired:${repaired.length}`);

  // 2. STRUCTURE — the slots that are grammar, not vocabulary.
  const route = readRoute(text);
  const quantity = parseRequestedQuantity(text) || undefined;
  const budget = norm.budget ?? readBudget(text) ?? readBudget(original);
  const pincode = readPincode(text);
  const passengers = readPassengers(text);
  const nearMe = isNearMe(text);
  const date = readIsoDate(text) || parseSpokenDate(text, now);
  if (route) evidence.push('route');
  if (quantity) evidence.push(`quantity:${quantity.label}`);
  if (budget) evidence.push(`budget:${budget}`);
  if (nearMe) evidence.push('near-me');
  if (passengers) evidence.push(`passengers:${passengers}`);

  // 3. CATEGORY — an explicit word/shop first, then the lexicon, then the normalizer's own keyword read.
  const decided = readVertical(text, norm.keywordVertical as string | undefined);
  let vertical = decided.vertical;
  evidence.push(...decided.evidence);

  // A route with no transport word is a journey question: flights is the honest default ("delhi se mumbai kitna").
  if (!vertical && route) {
    vertical = 'flights';
    evidence.push('route-default:flights');
  }

  // 4. CITY — the parser's read, else the first real place name in the sentence.
  let city = String((norm as any).city || '').trim() || undefined;
  if (!city) {
    const places = findPlaces(text);
    if (places.length) city = places[0];
  }
  if (!city) {
    // findPlaces()/repairPlace() skip tokens under four letters, which silently dropped real short city names:
    // "goa me sasta hotel" read as no city at all. These three-letter names are unambiguous in a travel question.
    for (const token of text.split(/\s+/)) {
      const raw = token.replace(/[^A-Za-z]/g, '').toLowerCase();
      if (raw.length !== 3 || !SHORT_CITIES.has(raw)) continue;
      city = raw.charAt(0).toUpperCase() + raw.slice(1);
      evidence.push(`short-city:${city}`);
      break;
    }
  }

  // 5. QUERY — the words worth searching, never the whole sentence when a subject is clear.
  const subject = ((): string => {
    if (quantity && vertical === 'grocery') {
      const pack = quantity.label;
      const rest = text
        .replace(/\b\d+(?:\.\d+)?\s*(g|kg|ml|l|pack|pcs|piece|pieces)\b/gi, ' ')
        .replace(/\b(ka|ki|ke|rate|price|kitna|kitne|hai|hain|batao|chahiye|chahie|please|pls|mujhe|bhai)\b/gi, ' ')
        .replace(/\s+/g, ' ').trim();
      return rest ? `${pack} ${rest}` : pack;
    }
    if (route && (vertical === 'flights' || vertical === 'bus' || vertical === 'cab')) {
      return `${route.from} to ${route.to}`;
    }
    // "near me" is a location intent, not something a merchant site can match on.
    return text
      .replace(/\b(near\s*me|nearby|near\s*by|paas\s*me|aas\s*paas|nazdeek|najdeek|around\s*me|mera\s*aas)\b/gi, ' ')
      .replace(/\s+/g, ' ').trim() || text;
  })();

  if (!vertical) return { vertical: null, query: subject, city, date, budget, quantity, route, pincode, passengers, nearMe, repaired, evidence };
  return { vertical, query: subject, city, date, budget, quantity, route, pincode, passengers, nearMe, repaired, evidence };
}

/** The engine's vertical names → the app's names (banking == account). */
export function toEngineVertical(vertical: BrainVertical | null): VerticalId | null {
  if (!vertical) return null;
  const mapped = vertical === 'account' ? 'banking' : vertical;
  return (ALL_VERTICALS as string[]).includes(mapped) ? (mapped as VerticalId) : null;
}

/**
 * Refine an already-parsed query with what this engine can add. Only fills gaps: a value the deterministic parser
 * already produced is never overwritten, and nothing price/seller/URL shaped can enter from here.
 */
export function refineParsedQuery(query: ParsedQuery): ParsedQuery {
  const brain = readQuestion(String(query.rawQuery || ''));
  if (!brain.vertical && !brain.city && !brain.pincode && !brain.date) return query;
  const refined: ParsedQuery = { ...query };
  const engineVertical = toEngineVertical(brain.vertical);
  if (!refined.vertical && engineVertical) {
    refined.vertical = engineVertical;
    (refined as any).verticalConfidence = 0.7;
  }
  if (brain.city && !refined.location?.city) refined.location = { ...(refined.location || {}), city: brain.city };
  if (brain.pincode && !refined.location?.pincode) refined.location = { ...(refined.location || {}), pincode: brain.pincode };
  if (brain.date && !refined.travelDates?.depart) refined.travelDates = { ...(refined.travelDates || {}), depart: brain.date };
  if (brain.passengers && !refined.parties) refined.parties = { passengers: brain.passengers };
  if (brain.route && !refined.entityName) refined.entityName = `${brain.route.from} to ${brain.route.to}`;
  if (brain.quantity) {
    refined.configuration = { ...(refined.configuration || {}) };
    const key = 'quantity';
    if (!refined.configuration[key]) refined.configuration[key] = brain.quantity.label;
  }
  return refined;
}
