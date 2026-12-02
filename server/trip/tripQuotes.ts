/**
 * PLAN MY TRIP - live prices for the PDF.
 *
 * OWNER 2 Dec: "hotel, flight, car price in this quotation needs to be mentioned in the above pdf. muje pdf
 * hr city hr destination ka real time chaiye". So the plan is no longer only an AI estimate: before the PDF
 * is written, the same metasearch the site runs is asked for real hotel, flight and cab rows for THIS
 * destination, and the cheapest real options go into the document with the seller's name and the time they
 * were read.
 *
 * Honesty rules:
 *  - a component with no real row is shown as "no live price right now", never invented;
 *  - every row carries its seller and the timestamp of the read, because fares move;
 *  - nothing is presented as a booking or as a guaranteed price.
 */
import { runSearchPolled, type SearchInput } from '../search/searchOrchestrator';

export interface LiveQuote {
  seller: string;
  title: string;
  price: number;
  currency: string;
  /** Where the row came from, when the seller publishes a link we are allowed to send users to. */
  url?: string;
  detail?: string;
}
export interface LiveQuotes {
  city: string;
  /** Departure city the flight panel was priced from. */
  origin: string;
  readAt: string;
  hotels: LiveQuote[];
  flights: LiveQuote[];
  cabs: LiveQuote[];
  /** Per-vertical honest status so the PDF can say "not available" instead of staying silent. */
  status: { hotels: string; flights: string; cabs: string };
}

const MAX_PER_KIND = 3;
const PER_SEARCH_MS = 9_000;
/** Flights are the slowest surface (international routes fan out to many sellers), so they get more room. */
const FLIGHT_SEARCH_MS = 16_000;
/** Hard ceiling for the whole price read, so the PDF is never held hostage by a slow seller. */
const TOTAL_BUDGET_MS = 32_000;
let budgetDeadline = Number.POSITIVE_INFINITY;

const money = (x: unknown) => {
  const v = Math.round(Number(x));
  return Number.isFinite(v) && v > 0 ? v : 0;
};

/** Pick the cheapest distinct rows for one vertical, dropping rows without a real price. */
function pickRows(results: any[], limit = MAX_PER_KIND, allowUnpriced = false): LiveQuote[] {
  const seen = new Set<string>();
  const rows: LiveQuote[] = [];
  for (const r of results || []) {
    const price = money(r?.prices?.effectivePrice ?? r?.prices?.mandatoryTotal ?? r?.primaryPrice);
    // Cab apps publish the fare inside the app, not on a page we can read: the row still names the option
    // and the car, so it is kept with price 0 and rendered as "fare shown in the app" rather than dropped
    // (a quotation that silently omits transfers is worse than one that says where the fare lives).
    if (!price && !allowUnpriced) continue;
    const seller = String(r?.seller || r?.provider || r?.source || '').trim();
    const title = String(r?.title || '').trim();
    if (!title) continue;
    const key = `${seller}|${price}|${title.slice(0, 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const specs = r?.specs || {};
    const detailParts = [
      specs['airline'] || specs['flight number'],
      specs['departure'] && specs['arrival'] ? `${specs['departure']} - ${specs['arrival']}` : '',
      specs['duration'] || specs['duration text'],
      specs['room'] || specs['room type'],
      specs['rating'] ? `${specs['rating']} rated` : '',
      specs['car'] || specs['vehicle'],
    ].filter(Boolean).map((x: any) => String(x).slice(0, 40));
    rows.push({
      seller: seller || 'Partner',
      title: title.slice(0, 90),
      price,
      currency: String(r?.prices?.currency || 'INR'),
      url: typeof r?.sellerUrl === 'string' && /^https?:\/\//.test(r.exitUrl || r.sellerUrl) ? String(r.exitUrl || r.sellerUrl) : undefined,
      detail: detailParts.join('  |  ') || undefined,
    });
  }
  rows.sort((a, b) => a.price - b.price);
  return rows.slice(0, limit);
}


/**
 * Flights are quoted airport to airport. A bare city name works for domestic routes (the workers know the
 * Indian city -> airport map) but not for an international one, so the departure is expressed as
 * "<city> airport" whenever the geocoder can place it. If it cannot, the city name is kept as given.
 */
async function resolveOriginCity(city: string): Promise<string> {
  const name = String(city || '').trim();
  if (!name) return 'Delhi';
  if (/airport/i.test(name)) return name;
  try {
    const { photonGeocode } = await import('../workers/parsers/osmTravel');
    const hit = await Promise.race([
      photonGeocode(`${name} airport`),
      new Promise((r) => setTimeout(() => r(null), 3_000)),
    ]);
    return hit ? `${name} airport` : name;
  } catch {
    return name;
  }
}

/**
 * runSearchPolled polls until the pipeline reports it is settled, and a slow seller can push that well past
 * the deadline it was given (measured: a Bangkok flight read took 143 s). The quotation needs a hard ceiling,
 * so each read races the poll against its own timer and settles for whatever is on hand.
 */
function withHardTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then((v) => { clearTimeout(timer); resolve(v); }).catch(() => { clearTimeout(timer); resolve(null); });
  });
}

async function one(input: SearchInput, perMs = PER_SEARCH_MS): Promise<any[] | null> {
  try {
    const res = await withHardTimeout(runSearchPolled({ ...input, coldDeadlineMs: 6_000 }, perMs), perMs + 2_000);
    const rows = Array.isArray(res?.results) ? res.results : [];
    // A cold sweep can answer empty while its sources are still warming, so ONE short second attempt is worth
    // it. It is skipped when the caller's overall budget is nearly gone: a quotation that takes 90 s is worse
    // than one panel honestly saying "no live price right now".
    if (rows.length || Date.now() > budgetDeadline) return rows;
    const retry = await withHardTimeout(runSearchPolled({ ...input, coldDeadlineMs: 5_000 }, perMs), perMs + 2_000);
    return Array.isArray(retry?.results) ? retry.results : rows;
  } catch {
    return null;
  }
}

/**
 * Read the three price surfaces the quotation needs. All three run in parallel and each is capped, so a slow
 * seller costs the PDF seconds, not minutes; a failed one is reported as unavailable rather than faked.
 */
export async function fetchLiveQuotes(city: string, startDate: string, originCity?: string): Promise<LiveQuotes> {
  const place = String(city || '').trim();
  const checkin = String(startDate || '').slice(0, 10);
  const checkout = (() => {
    const d = new Date(`${checkin}T00:00:00Z`);
    if (!Number.isFinite(d.getTime())) return '';
    d.setUTCDate(d.getUTCDate() + 2);
    return d.toISOString().slice(0, 10);
  })();

  // Flights and cabs are ROUTE verticals: they need "A to B", not a bare destination. The departure side
  // defaults to the traveller's own city and falls back to Delhi, and the cab leg runs airport -> city
  // centre, which is the transfer every quotation actually needs. Without this the two panels were empty.
  const from = await resolveOriginCity(String(originCity || '').trim() || 'Delhi');
  // The cab sources resolve PLACE NAMES through geocoding, so "X Airport -> X City Centre" resolves to
  // nothing and the panel came back empty. The transfer a quotation needs is airport -> the city itself.
  const cabFrom = `${place} Airport`;
  const cabTo = place;
  budgetDeadline = Date.now() + TOTAL_BUDGET_MS;
  const [hotels, flights, cabs] = await Promise.all([
    one({ query: `hotels in ${place}`, vertical: 'hotels', city: place, travelDates: { depart: checkin, return: checkout } }),
    // "<city> airport" is what makes the flight sources answer for an international route; the domestic
    // workers understand the bare city, and both forms are accepted.
    one({ query: `flights from ${from} to ${place} airport`, vertical: 'flights', city: place, travelDates: { depart: checkin } }, FLIGHT_SEARCH_MS),
    one({ query: `cab from ${cabFrom} to ${cabTo}`, vertical: 'cab', city: place, from: cabFrom, to: cabTo }),
  ]);

  const status = (rows: any[] | null, kind: string) =>
    rows === null ? `${kind}: the sources did not answer in time` : rows.length ? '' : `${kind}: no live price right now`;

  return {
    city: place,
    origin: from,
    readAt: new Date().toISOString(),
    hotels: pickRows(hotels || []),
    flights: pickRows(flights || []),
    cabs: pickRows(cabs || [], MAX_PER_KIND, true),
    status: {
      hotels: status(hotels, 'Hotels'),
      flights: status(flights, 'Flights'),
      cabs: status(cabs, 'Cabs'),
    },
  };
}

/** Cheapest real price for a component, used to anchor the budget when live rows exist. */
export function cheapest(q: LiveQuote[]): number {
  return q.length ? q[0].price : 0;
}
