/**
 * PLAN MY TRIP - the planner (no model, no external AI).
 *
 * OWNER 3 Dec: "hume itinerary ke liye google ai ki kya jaroorat hai humere system ko hi itna smart bnao ki ye
 * sb khud kr le aur multiple place add krne ka option v do, kyunki jaroori thori hai hai ki ek hi city explore
 * kre user."
 *
 * The itinerary now comes from itinerary.ts over the attraction corpus in attractions.ts, and the prices come
 * from the same live metasearch the site runs. Nothing here calls Gemini; GEMINI_API_KEY is no longer needed
 * for this feature at all.
 */
import { settings } from '../common/settings';
import { fetchLiveQuotes, cheapest, type LiveQuotes } from './tripQuotes';
import { buildItinerary, allocateNights, type Stop } from './itinerary';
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
    basis: { stay: 'live' | 'estimate'; transport: 'live' | 'estimate' };
  };
  tips: { bestTime: string; visa: string[]; money: string[]; safety: string[] };
  quotes?: LiveQuotes;
  gatewayNote?: string;
  /** True when part of the plan is a generic template because we have no corpus entry for that place. */
  genericNote?: string;
  source: 'engine';
}

export interface TripInput {
  /** Display label for the whole trip: a country, or the first place. */
  destination: string;
  days: number;
  startDate?: string;
  travellers?: string;
  /** Departure city for the flight row. Optional: when blank the planner picks the usual metro. */
  origin?: string;
  /** Stops in order. Nights may be 0 when the traveller only named the places. */
  stops: Stop[];
}

const clampInt = (n: unknown, lo: number, hi: number, d: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
};
const str = (x: unknown, max: number) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * OWNER 3 Dec: "number of person, flight destination daalne ka v option do aur wo optional hona chaiye".
 * The form may send a count (travellers=3, or people/persons/pax) or the label the PDF prints ("3 Adults").
 * Both end up as the same label, and a blank stays the previous default so old links keep working.
 */
function travellersOf(raw: any): string {
  const direct = str(raw?.travellers ?? raw?.people ?? raw?.persons ?? raw?.pax, 40);
  if (!direct) return '2 Adults';
  const n = Number(direct);
  if (Number.isFinite(n)) {
    const adults = Math.min(12, Math.max(1, Math.round(n)));
    return `${adults} ${adults === 1 ? 'Adult' : 'Adults'}`;
  }
  return direct;
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function startDateOf(input: TripInput, now = new Date()): string {
  const given = String(input.startDate || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(given) && given >= now.toISOString().slice(0, 10)) return given;
  return addDays(now.toISOString().slice(0, 10), 30);
}

/** Accept "Goa, Jaipur", [{name, nights}], or a single destination, and normalise to stops. */
function stopsOf(raw: any, destination: string, nights: number): Stop[] {
  const cleanName = (x: unknown) => str(x, 40).replace(/[^\p{L}\p{N}\s,.'-]/gu, '').trim();
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const parsed: Stop[] = list
    .map((entry: any) => typeof entry === 'string'
      ? { name: cleanName(entry), nights: 0 }
      : { name: cleanName(entry?.name), nights: clampInt(entry?.nights, 0, 20, 0) })
    .filter((s: Stop) => s.name.length >= 2);
  if (parsed.length) return allocateNights(parsed, nights);
  // No stops given: a country is spread across its usual areas, a city is one stop.
  const areas = areasFor(destination);
  if (areas?.length) {
    const picked = areas.slice(0, nights >= 6 ? 3 : 2).map((name) => ({ name, nights: 0 }));
    return allocateNights(picked, nights);
  }
  return [{ name: destination, nights }];
}

export function normalizeTripInput(raw: any): TripInput | null {
  const destination = str(raw?.destination, 60).replace(/[^\p{L}\p{N}\s,.'-]/gu, '').trim();
  const days = clampInt(raw?.days, 2, 14, 0);
  if (!days) return null;
  const stopsRaw = raw?.places ?? raw?.stops ?? null;
  const hasStops = Array.isArray(stopsRaw) ? stopsRaw.length > 0 : typeof stopsRaw === 'string' && stopsRaw.trim().length > 0;
  if (!destination && !hasStops) return null;
  const nights = days - 1;
  const stops = stopsOf(stopsRaw, destination || 'Trip', nights);
  if (!stops.length) return null;
  return {
    destination: destination || stops[0].name,
    days,
    startDate: str(raw?.startDate, 10),
    travellers: travellersOf(raw),
    origin: str(raw?.origin ?? raw?.from ?? raw?.departureCity, 40),
    stops,
  };
}

/**
 * Ground the engine's estimate in live prices: the cheapest real hotel per stop, the cheapest real cab, and a
 * flight row from the departure city to the first stop. Anything missing keeps the estimate and says so.
 */
export function groundPlan(plan: TripPlan, quotes: LiveQuotes, hotelNight: number): TripPlan {
  const cabDay = cheapest(quotes.cabs);
  const basis = { ...plan.budget.basis };
  let { stay, transport } = plan.budget;
  if (hotelNight > 0) { stay = hotelNight * plan.nights; basis.stay = 'live'; }
  if (cabDay > 0) { transport = cabDay * plan.days; basis.transport = 'live'; }
  const total = stay + plan.budget.activities + transport + plan.budget.food;
  const parts: string[] = [];
  parts.push(basis.stay === 'live'
    ? `Stay priced from the cheapest live hotel row (${'\u20B9'} ${hotelNight.toLocaleString('en-IN')} per night x ${plan.nights} nights).`
    : 'Stay is an estimate: no live hotel price came back for this route.');
  parts.push(basis.transport === 'live'
    ? `Local transport priced from the cheapest live cab row (${'\u20B9'} ${cabDay.toLocaleString('en-IN')} per day x ${plan.days} days).`
    : 'Local transport is an estimate, including the inter-city transfers.');
  if (quotes.flights.length) parts.push('Flight options are listed separately and are not part of this total.');
  return { ...plan, quotes, budget: { stay, activities: plan.budget.activities, transport, food: plan.budget.food, total, note: parts.join(' '), basis } };
}

export async function planTrip(rawInput: TripInput): Promise<TripPlan> {
  // Callers pass either a normalised input or the raw request body; normalise here so a missing `stops` can
  // never crash the job (a raw {destination, days} is exactly what a simple client sends).
  const input: TripInput = Array.isArray((rawInput as any)?.stops) && (rawInput as any).stops.length
    ? rawInput
    : (normalizeTripInput(rawInput) || rawInput);
  const start = startDateOf(input);
  const nights = input.days - 1;
  const engine = buildItinerary({
    stops: input.stops,
    startDate: start,
    travellers: input.travellers || '2 Adults',
    tripLabel: input.destination,
  });

  const food = 900 * input.days * (/(\d+)\s*adult/i.test(input.travellers || '') ? Math.max(1, Math.min(4, parseInt(RegExp.$1, 10))) : 2);
  const plan: TripPlan = {
    destination: input.destination,
    days: input.days,
    nights,
    title: engine.title,
    summary: engine.summary,
    travellers: input.travellers || '2 Adults',
    createdOn: new Date().toISOString().slice(0, 10),
    stays: input.stops.map((s) => ({ place: s.name, nights: s.nights })),
    itinerary: engine.days,
    activityCount: engine.days.reduce((a, d) => a + d.activities.length, 0),
    budget: {
      stay: 4200 * nights,
      activities: engine.activitiesCost,
      transport: 1400 * input.days + 3500 * Math.max(0, input.stops.length - 1),
      food,
      total: 0,
      note: '',
      basis: { stay: 'estimate', transport: 'estimate' },
    },
    tips: engine.tips,
    source: 'engine',
    ...(engine.hasGenericDays
      ? { genericNote: 'Part of this route is a general template: we only name venues we can vouch for, so check local listings for the stops without a detailed plan.' }
      : {}),
  };
  plan.budget.total = plan.budget.stay + plan.budget.activities + plan.budget.transport + plan.budget.food;

  try {
    const first = resolveDestination(input.stops[0]?.name || input.destination);
    // One price read for the route: hotels in the first stop anchor the stay, cabs anchor local transport.
    const quotes = await fetchLiveQuotes(first.priceCity, start, input.origin);
    const grounded = groundPlan(plan, quotes, cheapest(quotes.hotels));
    const note = first.viaGateway ? `${input.destination} is priced from ${first.priceCity}, its main gateway.` : '';
    return note ? { ...grounded, gatewayNote: note } : grounded;
  } catch {
    return plan; // live prices are an addition, never a dependency
  }
}
