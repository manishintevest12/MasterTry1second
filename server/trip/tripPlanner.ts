/**
 * PLAN MY TRIP - the planner.
 *
 * Two answers in (destination, number of days), one validated plan out. Gemini writes the itinerary as
 * strict JSON; everything it returns is re-validated and clamped here, and when the model is unavailable
 * or answers badly a deterministic plan is built instead, so the user always gets a PDF.
 *
 * Honesty rules: prices are labelled estimates, hotel names are suggestions (never a booking), and nothing
 * claims availability. The model is told not to invent phone numbers, emails, agent names or booking links.
 */
import { settings } from '../common/settings';
import { MASTER_MODEL } from '../ai/masterPrompt';
import { fetchLiveQuotes, cheapest, type LiveQuotes } from './tripQuotes';
import { resolveDestination, areasFor } from './destination';

export interface TripActivity { name: string; duration: string; detail: string }
export interface TripDay {
  day: number;
  date: string;
  place: string;
  theme: string;
  stayName?: string;
  stayNote?: string;
  checkIn?: string;
  checkOut?: string;
  activities: TripActivity[];
  meals: string;
}
export interface TripStay { place: string; nights: number }
export interface TripPlan {
  destination: string;
  days: number;
  nights: number;
  title: string;
  summary: string;
  travellers: string;
  createdOn: string;
  stays: TripStay[];
  itinerary: TripDay[];
  activityCount: number;
  budget: {
    stay: number; activities: number; transport: number; food: number; total: number; note: string;
    /** Which numbers came from a live seller row this minute, and which are AI estimates. */
    basis: { stay: 'live' | 'estimate'; transport: 'live' | 'estimate' };
  };
  tips: { bestTime: string; visa: string[]; money: string[]; safety: string[] };
  /** Real hotel / flight / cab prices read for this destination just before the PDF was written. */
  quotes?: LiveQuotes;
  /** Set when a country was priced from its gateway city (Thailand -> Bangkok). */
  gatewayNote?: string;
  source: 'ai' | 'fallback';
}

export interface TripInput { destination: string; days: number; startDate?: string; travellers?: string }

const clampInt = (n: unknown, lo: number, hi: number, d: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
};
const str = (x: unknown, max: number) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (x: unknown) => { const v = Math.round(Number(x)); return Number.isFinite(v) && v > 0 ? Math.min(v, 5_000_000) : 0; };

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Next sensible start date: 30 days out unless the user gave a valid future date. */
function startDateOf(input: TripInput, now = new Date()): string {
  const given = String(input.startDate || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(given) && given >= now.toISOString().slice(0, 10)) return given;
  return addDays(now.toISOString().slice(0, 10), 30);
}

export function normalizeTripInput(raw: any): TripInput | null {
  const destination = str(raw?.destination, 60).replace(/[^\p{L}\p{N}\s,.'-]/gu, '').trim();
  const days = clampInt(raw?.days, 2, 14, 0);
  if (destination.length < 2 || !days) return null;
  return {
    destination,
    days,
    startDate: str(raw?.startDate, 10),
    travellers: str(raw?.travellers, 40) || '2 Adults',
  };
}

const SYSTEM = `You are Try1Second's trip planner. You write realistic, well-paced holiday itineraries for travellers from India.
Rules:
- Output ONLY the JSON object requested, no prose, no markdown.
- Use real places, real attractions and realistic travel times. Do not invent venues.
- Hotel names must be real, well-known properties in that area, described only as a suggestion.
- NEVER include phone numbers, email addresses, agent or person names, payment links or booking URLs.
- Prices are rough estimates in Indian rupees (INR) for the whole group, and must be plausible for the destination.
- Group days by area: do not zig-zag between distant places. Allow a day for arrival and a day for departure.`;

function prompt(input: TripInput, start: string): string {
  const areas = areasFor(input.destination);
  const areaLine = areas?.length
    ? `\nThis is a country: build the route across a realistic subset of these areas, in a sensible order - ${areas.join(', ')}. Do not try to cover all of them.`
    : '';
  return `Plan a ${input.days}-day trip (${input.days - 1} nights) to "${input.destination}" for ${input.travellers}, starting ${start}.${areaLine}
Return JSON exactly in this shape:
{
 "title": "short catchy trip name, e.g. Memorable Thailand Holiday",
 "summary": "2-3 sentence overview of the trip and its highlights",
 "stays": [{"place":"area/city","nights":2}],
 "days": [{
   "day":1, "place":"must equal one stays[].place", "theme":"short line about the day",
   "stayName":"real hotel suggestion (only on the day of check-in to a new stay, else empty)",
   "stayNote":"area and star category, e.g. Ao Nang, 4 Star",
   "checkIn":"hotel name on check-in day else empty", "checkOut":"hotel name on check-out day else empty",
   "activities":[{"name":"activity or transfer","duration":"e.g. 4 hrs","detail":"1-2 sentences with real specifics"}],
   "meals":"e.g. Breakfast included at the hotel"
 }],
 "budget": {"stay":0,"activities":0,"transport":0,"food":0,"note":"one sentence on what the estimate covers"},
 "tips": {"bestTime":"one sentence","visa":["..."],"money":["..."],"safety":["..."]}
}
Constraints: sum of stays[].nights must equal ${input.days - 1}; days must have exactly ${input.days} entries numbered 1..${input.days}; 1 to 3 activities per day; 3 to 5 tips per list.`;
}

function validate(raw: any, input: TripInput, start: string): TripPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const nights = input.days - 1;
  const stays: TripStay[] = (Array.isArray(raw.stays) ? raw.stays : [])
    .map((s: any) => ({ place: str(s?.place, 40), nights: clampInt(s?.nights, 1, 14, 0) }))
    .filter((s: TripStay) => s.place && s.nights > 0);
  if (!stays.length) return null;
  // The stays must add up to the nights asked for; trim or pad the last one rather than reject a good plan.
  let total = stays.reduce((a, s) => a + s.nights, 0);
  while (total > nights && stays.length) {
    const last = stays[stays.length - 1];
    const cut = Math.min(last.nights, total - nights);
    last.nights -= cut; total -= cut;
    if (last.nights <= 0) stays.pop();
  }
  if (total < nights && stays.length) stays[stays.length - 1].nights += nights - total;
  if (!stays.length) return null;

  const rawDays: any[] = Array.isArray(raw.days) ? raw.days : [];
  if (rawDays.length < input.days) return null;
  const places = new Set(stays.map((s) => s.place));
  const itinerary: TripDay[] = [];
  for (let i = 0; i < input.days; i++) {
    const d = rawDays[i] || {};
    const acts: TripActivity[] = (Array.isArray(d.activities) ? d.activities : []).slice(0, 4)
      .map((a: any) => ({ name: str(a?.name, 120), duration: str(a?.duration, 20) || '2 hrs', detail: str(a?.detail, 420) }))
      .filter((a: TripActivity) => a.name);
    const place = places.has(str(d.place, 40)) ? str(d.place, 40) : stays[Math.min(i, stays.length - 1)].place;
    itinerary.push({
      day: i + 1,
      date: addDays(start, i),
      place,
      theme: str(d.theme, 160) || `Day ${i + 1} in ${place}`,
      stayName: str(d.stayName, 100) || undefined,
      stayNote: str(d.stayNote, 100) || undefined,
      checkIn: str(d.checkIn, 100) || undefined,
      checkOut: str(d.checkOut, 100) || undefined,
      activities: acts,
      meals: str(d.meals, 160),
    });
  }
  const b = raw.budget || {};
  const stay = money(b.stay), activities = money(b.activities), transport = money(b.transport), food = money(b.food);
  const sum = stay + activities + transport + food;
  if (!(sum > 0)) return null;
  const tipList = (x: unknown) => (Array.isArray(x) ? x : []).map((t) => str(t, 220)).filter(Boolean).slice(0, 5);
  const tips = raw.tips || {};
  return {
    destination: input.destination,
    days: input.days,
    nights,
    title: str(raw.title, 70) || `${input.destination} Holiday`,
    summary: str(raw.summary, 600) || `A ${input.days}-day plan for ${input.destination}.`,
    travellers: input.travellers || '2 Adults',
    createdOn: new Date().toISOString().slice(0, 10),
    stays,
    itinerary,
    activityCount: itinerary.reduce((a, d) => a + d.activities.length, 0),
    budget: { stay, activities, transport, food, total: sum, note: str(b.note, 240) || 'Estimate for the whole group.', basis: { stay: 'estimate', transport: 'estimate' } },
    tips: { bestTime: str(tips.bestTime, 240) || 'Check the season before you book.', visa: tipList(tips.visa), money: tipList(tips.money), safety: tipList(tips.safety) },
    source: 'ai',
  };
}

/** Deterministic plan used when the model is unavailable: honest, generic, clearly an estimate. */
export function fallbackPlan(input: TripInput, start: string): TripPlan {
  const nights = input.days - 1;
  const place = input.destination;
  const itinerary: TripDay[] = [];
  for (let i = 0; i < input.days; i++) {
    const first = i === 0, last = i === input.days - 1;
    itinerary.push({
      day: i + 1,
      date: addDays(start, i),
      place,
      theme: first ? `Arrive in ${place} and settle in` : last ? 'Last morning and departure' : `Explore ${place}`,
      stayName: first ? `A well-rated hotel in ${place}` : undefined,
      stayNote: first ? 'Pick by budget on try1second.com' : undefined,
      checkIn: first ? `Hotel in ${place}` : undefined,
      checkOut: last ? `Hotel in ${place}` : undefined,
      activities: first
        ? [{ name: `Airport or station transfer to your hotel in ${place}`, duration: '1 hr', detail: 'Book a cab or use pre-paid transport on arrival.' }]
        : last
          ? [{ name: `Transfer from your hotel in ${place} to the airport or station`, duration: '1 hr', detail: 'Leave early to allow for traffic and check-in.' }]
          : [{ name: `Local sightseeing in ${place}`, duration: '6 hrs', detail: `Visit the top attractions in ${place}. Ask your hotel for current timings.` }],
      meals: 'Breakfast, if included by your hotel',
    });
  }
  const stay = 4500 * nights * 1, activities = 1800 * input.days, transport = 1200 * input.days, food = 900 * input.days;
  return {
    destination: place, days: input.days, nights,
    title: `${place} Getaway`,
    summary: `A ${input.days}-day plan for ${place}. The AI planner was not available, so this is a simple outline you can customise. Compare live hotel and flight prices on Try1Second.`,
    travellers: input.travellers || '2 Adults',
    createdOn: new Date().toISOString().slice(0, 10),
    stays: [{ place, nights }],
    itinerary,
    activityCount: itinerary.reduce((a, d) => a + d.activities.length, 0),
    budget: { stay, activities, transport, food, total: stay + activities + transport + food, note: 'Generic mid-range estimate for the whole group.', basis: { stay: 'estimate', transport: 'estimate' } },
    tips: {
      bestTime: 'Check the weather for your dates before you book.',
      visa: ['Check entry rules and visa needs for your passport before booking.'],
      money: ['Carry some local cash and a card that works abroad or in the city.'],
      safety: ['Keep copies of your ID and bookings.', 'Buy travel insurance for longer trips.'],
    },
    source: 'fallback',
  };
}

/**
 * OWNER 2 Dec: the quotation must show real hotel, flight and car prices for whatever destination was asked
 * for - Thailand was only an example. The AI numbers stay as the planning estimate, but when a live row
 * exists it becomes the figure the document leads with, and the note says which is which.
 */
export function groundPlanInLivePrices(plan: TripPlan, quotes: LiveQuotes): TripPlan {
  const hotelNight = cheapest(quotes.hotels);
  const cabDay = cheapest(quotes.cabs);
  const basis = { ...plan.budget.basis };
  let { stay, transport, food, activities, note } = plan.budget;
  if (hotelNight > 0) {
    stay = hotelNight * plan.nights;
    basis.stay = 'live';
  }
  if (cabDay > 0) {
    transport = cabDay * plan.days;
    basis.transport = 'live';
  }
  const total = stay + activities + transport + food;
  const parts: string[] = [];
  parts.push(basis.stay === 'live'
    ? `Stay priced from the cheapest live hotel row (\u20B9 ${hotelNight.toLocaleString('en-IN')} per night x ${plan.nights} nights).`
    : 'Stay is an AI estimate (no live hotel price came back).');
  parts.push(basis.transport === 'live'
    ? `Local transport priced from the cheapest live cab row (\u20B9 ${cabDay.toLocaleString('en-IN')} per day x ${plan.days} days).`
    : 'Local transport is an AI estimate.');
  if (quotes.flights.length) parts.push('Flight options are listed separately and are not part of this total.');
  return {
    ...plan,
    quotes,
    budget: { stay, activities, transport, food, total, note: parts.join(' '), basis },
  };
}

export async function planTrip(input: TripInput): Promise<TripPlan> {
  const plan = await planTripCore(input);
  try {
    // A country is priced from its gateway city (Bangkok for Thailand); the document keeps the country name.
    const dest = resolveDestination(input.destination);
    const quotes = await fetchLiveQuotes(dest.priceCity, startDateOf(input));
    const grounded = groundPlanInLivePrices(plan, quotes);
    return dest.viaGateway
      ? { ...grounded, summary: `${grounded.summary} ${dest.note}`.trim(), gatewayNote: dest.note }
      : grounded;
  } catch {
    return plan; // live prices are an addition, never a dependency
  }
}

async function planTripCore(input: TripInput): Promise<TripPlan> {
  const start = startDateOf(input);
  if (!settings.aiAssistEnabled || !settings.geminiApiKey) {
    // Silent fallbacks hide a missing GEMINI_API_KEY for weeks; say so once per boot.
    if (!(globalThis as any).__t1sTripNoKeyLogged) {
      (globalThis as any).__t1sTripNoKeyLogged = true;
      console.warn(JSON.stringify({ level: 'WARN', module: 'Trip', message: 'GEMINI_API_KEY is not set (or AI_ASSIST=false): Plan My Trip is returning the generic outline' }));
    }
    return fallbackPlan(input, start);
  }
  try {
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey: settings.geminiApiKey });
    const call = ai.models.generateContent({
      model: MASTER_MODEL,
      contents: [{ role: 'user', parts: [{ text: prompt(input, start) }] }],
      config: {
        systemInstruction: SYSTEM,
        temperature: 0.6,
        responseMimeType: 'application/json',
        maxOutputTokens: 8000,
      },
    });
    const res: any = await Promise.race([
      call,
      new Promise((_, rej) => setTimeout(() => rej(new Error('trip planner timeout')), 45_000)),
    ]);
    const out = String(res?.text || '').replace(/```json|```/g, '').trim();
    const plan = validate(JSON.parse(out), input, start);
    return plan || fallbackPlan(input, start);
  } catch {
    return fallbackPlan(input, start); // the AI is an assist, never a dependency
  }
}
