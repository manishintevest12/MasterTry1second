/**
 * TRAVEL-DATE CORRECTNESS GATE (owner 2 Nov: "results yaha abhi v 2-11-2026 kas bata raha hai
 * jb ki maine 19-11-2026 search kiya please aise issue hr verticas fix kro").
 *
 * WHY: many fare-calendar sources (EaseMyTrip, MakeMyTrip, Air India, Air India Express, Akasa,
 * BudgetAir, AbhiBus...) publish a whole month of prices. Their parsers pick the requested day when
 * the calendar has it and otherwise fall back to "the cheapest upcoming day" - honest in intent, but
 * the row then enters a date-specific search carrying ANOTHER day's fare, and the card renders that
 * other day next to a 19 Nov search. On 2 Nov the cheapest upcoming day is often 2 Nov itself, which
 * is exactly the screenshot the owner sent.
 *
 * The catalogue floor already had a date check (searchOrchestrator buildLiveCtx). This module applies
 * the same rule to EVERY row that survives into the feed, whatever produced it (live source, cached
 * catalogue, presence card), so a new parser cannot reintroduce the bug.
 *
 * RULES
 *  - Only date-answering verticals are affected: flights, hotels, bus, cab, movies.
 *  - A row is dropped only when we can read its date AND it is provably not one of the requested
 *    dates. An undated row is kept (we cannot prove it wrong, and flight schedule/presence rows are
 *    honest reference rows).
 *  - Dates are compared as calendar dates after normalising the formats sources actually emit:
 *    ISO (2026-11-19), Indian (19/11/2026, 19-11-2026), US-ish (11/19/2026 only when unambiguous)
 *    and ISO-ish with slashes (2026/11/19).
 *  - A return trip accepts a row dated on the outbound OR the return date, never a third date.
 */

import { knownCityInText } from '../common/cityAlias';

/** Verticals whose result rows answer a specific date. */
// OWNER 3 Nov: "movies result ni de raha app mai usko fix kro". Root cause measured on production:
// the Flutter app sends travelDates.depart for movies (api.dart lists movies as dateSensitive), and
// with depart=2026-11-03 GET /api/scrape/live answered 0 items while the SAME call without dates
// answered 23. A movie listing is not a dated fare - its date is a showtime - so a requested date
// dropped every row the workers had. Movies are therefore no longer date-answering: showtime rows
// keep their own show_date in attributes for the UI to display, and the city/price rules still apply.
// OWNER 3 Nov 14:38: "cab mai results ni aa rahe ... website, app dono pr ni aa rahe" (screenshot:
// cab feed empty on "Chappan Dukan / MG Road, Indore to River Side Road, Indore" with the date picker
// on "Today (Ride Now)"). MEASURED on production, same query, cab:
//   no travelDates      -> 7 rows in 2.6s, 6 priced (Bharat Taxi 6, Uber 1)
//   travelDates.depart=2026-11-03 -> 0 rows on BOTH /api/scrape/live (0.75s) and /api/search (17.7s)
// The app and web always send the picker's date, so every cab row was being dropped by the date gate.
// A cab fare is not a dated fare: the flat one-way tables (Bharat Taxi, Savaari), the InDrive registry
// and ride-now quotes are the same on any date, so they carry no date to match. Cab is therefore not
// date-answering any more (same reasoning as movies in 28a72ac); the picker still shows Today/Ride Now
// and scheduled rides keep working, it just can no longer blank the feed.
export const DATE_ANSWERING_VERTICALS = ['flights', 'hotels', 'bus'];

const iso = (y: number, m: number, d: number): string => {
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return '';
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return `${y}-${mm}-${dd}`;
};

/**
 * Normalise a date string to YYYY-MM-DD, or '' when it cannot be read with confidence.
 * Indian formats are read day-first, which is what every partner site we read emits.
 */
export function normalizeTravelDate(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  // Drop a TIME part when one is present ("2026-11-19T00:00:00Z", "19/11/2026 06:00",
  // "19 Nov 2026 6:00 AM"). Splitting on the first space would eat "Nov 19, 2026", so only a
  // clock pattern is stripped.
  const head = s.replace(/[T ]\s*\d{1,2}:\d{2}.*$/, '').trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(head);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(head);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    // Day-first is the Indian convention (19/11/2026). Only fall back to month-first when the
    // day-first reading is impossible, so 11/19/2026 still resolves instead of being discarded.
    if (a > 12 && b <= 12) return iso(Number(m[3]), b, a);
    if (b > 12 && a <= 12) return iso(Number(m[3]), a, b);
    return iso(Number(m[3]), b, a);
  }
  // "19 Nov 2026" / "Nov 19, 2026"
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  m = /^(\d{1,2})\s*[- ]?\s*([a-zA-Z]{3,})\.?\s*[- ,]*\s*(\d{4})$/.exec(head);
  if (m) {
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mi >= 0) return iso(Number(m[3]), mi + 1, Number(m[1]));
  }
  m = /^([a-zA-Z]{3,})\.?\s*(\d{1,2}),?\s*(\d{4})$/.exec(head);
  if (m) {
    const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (mi >= 0) return iso(Number(m[3]), mi + 1, Number(m[2]));
  }
  return '';
}

/** The date a row actually answers, read from the fields sources and the catalogue use. */
/**
 * OWNER 9 Nov, "bus ko fix kro" + the pasted production log: every bus line read
 * "catalogue floor rows dropped for answering a different travel date ... asked 2026-11-09
 * dropped 40 kept 0 droppedOn {undated: 40}" and eleven seconds later "asked 2026-11-17 ...
 * dropped 40 kept 0" - the bus feed was empty for a dated search even though the rows carry
 * the date. Cause: by the time rows are cached and re-gated they are ComparisonItems whose
 * dates live in a TITLE-CASED `specs` bag ("Date", "journey date", "departure time"...) and in
 * `attributes.journey_date`, and this reader only looked at travel.date and six snake_case
 * attribute names. Anything it could not read was treated as undated and dropped.
 *
 * The date is now read from whichever of those shapes the row actually uses. Keys are matched
 * case-insensitively and with separators collapsed, so "journey date", "journey_date" and
 * "Journey Date" are the same field. Values are still only ACCEPTED when they parse as a real
 * date (normalizeTravelDate), so a free-text or malformed value can never be mistaken for one,
 * and rows with no readable date are still undated - the strict rule is unchanged.
 */
const DATE_KEYS = [
  'travel date', 'journey date', 'departure date', 'depart date', 'checkin date', 'check in date',
  'show date', 'checkin', 'check in', 'date',
].map((k) => k);

function dateKey(k: string): string {
  return k.toLowerCase().replace(/[_:\-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function lookupTravelDate(rec: any): string {
  if (!rec || typeof rec !== 'object') return '';
  const bag = new Map<string, unknown>();
  for (const k of Object.keys(rec)) {
    const key = dateKey(k);
    if (!bag.has(key)) bag.set(key, (rec as any)[k]);
  }
  for (const want of DATE_KEYS) {
    if (!bag.has(want)) continue;
    const n = normalizeTravelDate(bag.get(want));
    if (n) return n;
  }
  return '';
}

export function offerTravelDate(offer: any): string {
  const candidates: unknown[] = [
    offer?.travel?.date,
    offer?.travel?.travel_date,
    offer?.attributes?.travel_date,
    offer?.attributes?.departure_date,
    offer?.attributes?.depart_date,
    offer?.attributes?.date,
    offer?.attributes?.checkin,
    offer?.attributes?.check_in,
    offer?.attributes?.show_date,
  ];
  for (const c of candidates) {
    const n = normalizeTravelDate(c);
    if (n) return n;
  }
  // Same information in the shapes the answer pipeline actually carries.
  for (const bag of [offer?.travel, offer?.attributes, offer?.specs, offer?.specifications]) {
    const n = lookupTravelDate(bag);
    if (n) return n;
  }
  return '';
}

/** A seller/presence card never claims a fare or a specific day, so it may stay undated. */
export function isUndatedPresenceRow(o: any): boolean {
  const id = String(o?.id ?? '');
  const basis = String(o?.attributes?.price_basis ?? '');
  return id.startsWith('presence_') || basis === 'live_fares_unavailable';
}

export interface DateGateResult<T> {
  kept: T[];
  dropped: number;
  /** Rows dropped per resolved date, for the log line ("19th shows 2 Nov" debugging). */
  droppedOn: Record<string, number>;
}

/**
 * Drop rows that answer a different date than the one requested.
 * @param requested the travel dates the user actually asked for (depart, and return when set)
 */
export function enforceRequestedTravelDate<T>(
  offers: T[],
  vertical: string,
  requested: { depart?: string; return?: string; checkin?: string; checkout?: string } | undefined,
  opts: {
    strictUndated?: boolean;
    /**
     * HOTELS first-poll rule (owner 3 Nov: "fix hotels results now it should give results in
     * first poll").
     *
     * A hotel catalogue row is a PROPERTY, not a dated fare: the same Shimla hotel exists for
     * every check-in, and the row loses its date when it was mined without one. Strict mode used
     * to drop those rows, which emptied the first paint and made hotels answer only after the live
     * scan finished (~40s measured on 20 Nov Shimla: two polls of 0 rows, then 87 rows).
     *
     * With this flag an undated row is KEPT but stripped of every price and marked with the
     * existing owner-approved presence convention (price_basis 'live_fares_unavailable'), so the
     * first poll shows the hotels it knows while claiming no price, and the live scan replaces
     * them with dated, priced rows. Nothing wrong-dated is ever shown: a row carrying ANOTHER
     * date is still dropped exactly as before.
     */
    undatedAsPresence?: boolean;
  } = {},
): DateGateResult<T> {
  if (!DATE_ANSWERING_VERTICALS.includes(String(vertical))) {
    return { kept: offers, dropped: 0, droppedOn: {} };
  }
  const allowed = new Set(
    [requested?.checkin, requested?.depart, requested?.return]
      .map((d) => normalizeTravelDate(d))
      .filter(Boolean),
  );
  if (!allowed.size) return { kept: offers, dropped: 0, droppedOn: {} };
  const kept: T[] = [];
  const droppedOn: Record<string, number> = {};
  let presenceKept = 0;
  for (const o of offers) {
    const d = offerTravelDate(o);
    if (!d) {
      // STRICT mode (owner 3 Nov: "any row that does not match the exact requested date must
      // be instantly dropped"): a row we cannot date at all cannot be proven to answer this
      // search, and those are exactly the rows that produced "27 Nov search, 3 Nov card".
      // The one exception stays: a seller presence card never claims a fare or a day, so it is
      // honest reference (owner-requested 22 Oct) and is kept.
      if (opts.strictUndated && !isUndatedPresenceRow(o)) {
        if (opts.undatedAsPresence) {
          // keep the property/listing, claim no price, mark it with the presence convention
          const src: any = o;
          kept.push({
            ...src,
            prices: {
              ...(src?.prices || {}),
              listPrice: 0, mandatoryTotal: 0, effectivePrice: 0,
            },
            attributes: { ...(src?.attributes || {}), price_basis: 'live_fares_unavailable', undated_listing: '1' },
          } as T);
          presenceKept += 1;
          continue;
        }
        droppedOn['undated'] = (droppedOn['undated'] || 0) + 1;
        continue;
      }
      kept.push(o);
      continue;
    }
    if (allowed.has(d)) {
      kept.push(o);
      continue;
    }
    droppedOn[d] = (droppedOn[d] || 0) + 1;
  }
  if (presenceKept) droppedOn['undated_as_presence'] = presenceKept;
  return { kept, dropped: offers.length - kept.length, droppedOn };
}

/**
 * CITY GATE for hotels (found 3 Nov while answering the owner's 5-7 Nov question).
 *
 * Measured on production: `hotels in Shimla 5 Nov -> 7 Nov 2 adults` answered 40 rows from
 * w_hotels_agoda whose attributes.city is "Manali" (ids cat_8248314..., titles like "Honeymoon
 * Inn - Manali", per-night Agoda prices). The date gate had nothing to say because a catalogue
 * row carries no travel date, so a Shimla search could paint another city's properties with
 * prices - the same class of bug the owner keeps reporting, one field over.
 *
 * Rule, deliberately conservative: drop a hotel row only when it NAMES a city and that city is
 * not the requested one. A row with no city attribute is left alone (unproven is not wrong), and
 * no other vertical is touched.
 */
/** Two spellings of one city. Sellers split roughly evenly, so the gate must accept both. */
const CITY_ALIAS_GROUPS: string[][] = [
  ['bengaluru', 'bangalore'], ['gurugram', 'gurgaon'], ['mumbai', 'bombay'], ['kolkata', 'calcutta'],
  ['chennai', 'madras'], ['delhi', 'new delhi'], ['mysuru', 'mysore'], ['puducherry', 'pondicherry'],
  ['prayagraj', 'allahabad'], ['kochi', 'cochin'], ['thiruvananthapuram', 'trivandrum'],
  ['mangaluru', 'mangalore'], ['visakhapatnam', 'vizag'], ['varanasi', 'banaras'], ['ahmedabad', 'amdavad'],
];

/**
 * The city a FILM row is actually selling tickets in, or '' when the row names none.
 *
 * Owner 1 Dec 2026: an Indore search answered with "Movietime Cinemas, Gaba Chowk, Rudrapur" and
 * "Wave Cinemas, Rudrapur" — a different state's halls carrying this city's price. BookMyShow puts
 * the city straight in the booking path (`/movies/IND/indore/buytickets/...`), and every publisher
 * writes it into the theatre names, so a film row CAN be checked; it simply never was, because the
 * city gate only ever ran for hotels.
 */
function movieCityNamed(o: any): string {
  const bag: Record<string, any> = { ...(o?.attributes || {}), ...(o?.specs || {}) };
  const direct = [
    bag['city'], bag['location city'], o?.city, o?.location?.city,
  ].map((v) => String(v ?? '').trim()).filter(Boolean)[0];
  if (direct) return direct.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const urls = [bag['booking url'], bag['booking_url'], bag['movie page url'], bag['movie_page_url'], o?.sellerUrl, o?.seller_url]
    .map((v) => String(v ?? '')).filter((u) => /^https?:\/\//.test(u));
  for (const u of urls) {
    // BookMyShow: https://in.bookmyshow.com/movies/IND/indore/buytickets/ET00452908/20261201
    // and its movie page: https://in.bookmyshow.com/movies/indore/yeh-prem-mol-liya/ET00496261
    const bms = u.match(/\/movies\/[A-Z]{2,5}\/([a-z0-9-]+)\/(?:buytickets|movie)/i)
      || u.match(/\/movies\/([a-z][a-z-]{2,})\/[a-z0-9-]+\/ET\d+/i);
    if (bms) return bms[1].replace(/-/g, ' ').trim();
    // TicketNew and the other publishers put the city in the path:
    //   https://www.ticketnew.com/indore/movies/...  ,  .../chennai/movies/...
    // The shared city vocabulary decides, so an unknown word is never mistaken for a place.
    try {
      const path = new URL(u).pathname.replace(/[-/]+/g, ' ');
      const hit = knownCityInText(path);
      if (hit) return hit.toLowerCase();
    } catch { /* not a parseable URL: no city claim */ }
  }
  return '';
}

export function enforceRequestedCity<T>(offers: T[], vertical: string, city: string | undefined): { kept: T[]; dropped: number; droppedCities: Record<string, number> } {
  const want = String(city || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const v = String(vertical);
  if (!want || (v !== 'hotels' && v !== 'movies' && v !== 'movie')) return { kept: offers, dropped: 0, droppedCities: {} };
  if (v === 'movies' || v === 'movie') {
    // Same rule as hotels: only a row that NAMES another city is dropped. A District row that
    // names no city is left alone, because dropping the unknown would empty honest film lists.
    const aliases = new Set<string>([want]);
    for (const g of CITY_ALIAS_GROUPS) if (g.some((x) => want === x || want.startsWith(x + ' '))) g.forEach((x) => aliases.add(x));
    const firstToken = want.split(' ')[0];
    const kept: T[] = [];
    const droppedCities: Record<string, number> = {};
    for (const o of offers) {
      const named = movieCityNamed(o as any);
      const hit = !named || [...aliases].some((n) => named.includes(n)) || (firstToken.length > 3 && named.includes(firstToken));
      if (!hit) {
        droppedCities[named] = (droppedCities[named] || 0) + 1;
        continue;
      }
      kept.push(o);
    }
    return { kept, dropped: (offers || []).length - kept.length, droppedCities };
  }
  // OWNER 27 Nov: the same city is spelled differently by different sellers ("Bangalore" / "Bengaluru",
  // "Gurgaon" / "Gurugram"). Without this, a correct hotel is dropped for being spelled the other way.
  const aliases = new Set<string>([want]);
  for (const g of CITY_ALIAS_GROUPS) if (g.some((x) => want === x || want.startsWith(x + ' '))) g.forEach((x) => aliases.add(x));
  const kept: T[] = [];
  const droppedCities: Record<string, number> = {};
  const firstToken = want.split(' ')[0];
  for (const o of offers) {
    const src: any = o;
    // OWNER 27 Nov ("mai yaha search kr raha hoon indore ke Liye, results goa ke Liye aa raha hai"): the gate
    // only looked at attributes/travel/city, so a catalogue hotel whose city lived in `location.city` (or in
    // `location.address`) counted as "names no city" and was KEPT - an Agoda Goa property reached an Indore
    // answer. Every field a card can print its location from is read now; a row that still names no city at all
    // is left alone, because dropping unknown rows would empty honest feeds.
    const named = [
      src?.attributes?.city, src?.attributes?.destination, src?.travel?.city,
      src?.city, src?.location?.city, src?.location?.address,
    ]
      .map((v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
      .filter(Boolean)
      .join(' ');
    const hit = [...aliases].some((n) => named.includes(n)) || (firstToken.length > 3 && named.includes(firstToken));
    if (named && !hit) {
      droppedCities[named] = (droppedCities[named] || 0) + 1;
      continue;
    }
    kept.push(o);
  }
  return { kept, dropped: offers.length - kept.length, droppedCities };
}

/**
 * OWNER 3 Nov: "jab tak live price data ni aa raha tb tk kuch v show mt kro".
 *
 * The price-less cards (hotel properties kept as presence, seller presence rows, "price on site"
 * placeholders) must not appear at all until a live price exists for THIS search. This is a
 * deliberate reversal of the 2 Nov hotels first-poll behaviour: an empty answer with the honest
 * scan state beats a card that shows no price.
 *
 * Vertical-aware on purpose: loans / insurance / credit cards / bank accounts are lead requests
 * where no price exists at all, so they are never filtered here.
 */
// OWNER 9 Dec: a coupon carries an offer, not a rupee price, so the price gate must not delete every coupon row —
// that is why the coupons vertical answered empty even once it had a source.
const NO_PRICE_VERTICALS = ['loans', 'insurance', 'creditcards', 'account', 'banking', 'coupons'];

export function priceOfRow(o: any): number {
  const p = o?.prices || {};
  const n = (v: any) => {
    const x = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(x) && x > 0 ? x : 0;
  };
  // OWNER 3 Nov (flights screenshot: three "Price unavailable" cards on the web feed): the rows
  // the WEB receives are ComparisonItem shaped - the fare lives in `primaryPrice`, never in
  // prices.*. priceOfRow only looked at prices.*, so every item-shaped row read as priceless and
  // the No-Price-No-Card filter was a no-op on that surface. Both shapes are read here; a row is
  // priceless only when none of these carry a positive number.
  return n(p.effectivePrice) || n(p.mandatoryTotal) || n(p.listPrice)
    || n(o?.primaryPrice) || n(o?.primary_price) || n(o?.effectivePrice) || n(o?.effective_price)
    || n(o?.mandatoryTotal) || n(o?.mandatory_total) || n(o?.listPrice) || n(o?.list_price)
    || n(o?.price) || 0;
}

const MOVIE_VERTICALS = ['movies', 'movie'];

/**
 * A FILM IS NOT A PRICE TAG (owner 1 Dec 2026, runtime log: `cached price-less rows withheld
 * {"vertical":"movies","dropped":13,"kept":0}` and `{"vertical":"movies","dropped":22,"kept":15}`).
 *
 * No-Price-No-Card was written for e-commerce presence rows that say "price on site" and carry
 * nothing else. A movie row is different: it holds the poster, the showtimes, the theatres and a
 * real booking deeplink, and its fare comes from a separate seat-band lookup that a slow or
 * briefly gated gateway may not have answered yet. Applying the e-commerce rule to films meant a
 * single unlucky warm pass wiped the whole movie tab — the answer was not "no cheap films", it was
 * "13 films withheld", which is exactly what a shopper reads as "details nahi aa rahe".
 *
 * So a film row survives when it has EITHER a real fare OR real content to open. Rows that are
 * nothing but a title still go, and a film list is never replaced by an empty page.
 */
function movieRowHasContent(o: any): boolean {
  const bag: Record<string, any> = { ...(o?.attributes || {}), ...(o?.specs || {}) };
  const get = (k: string) =>
    String(bag[k] ?? bag[k.replace(/_/g, ' ')] ?? bag[k.replace(/ /g, '_')] ?? '');
  const shows = get('showtimes');
  const theatres = get('theatres');
  const booking = get('booking url') || get('booking_url') || String(o?.sellerUrl || o?.seller_url || '');
  return shows.length > 2 || theatres.length > 1 || /^(https?:\/\/|\/api\/out)/.test(booking);
}

export function dropUnpricedRows<T>(offers: T[], vertical: string): { kept: T[]; dropped: number } {
  if (NO_PRICE_VERTICALS.includes(String(vertical))) return { kept: offers, dropped: 0 };
  const all = offers || [];
  if (MOVIE_VERTICALS.includes(String(vertical))) {
    const keep = all.filter((o) => priceOfRow(o) > 0 || movieRowHasContent(o as any));
    // Everything unpriced AND empty is still a film list the source published; withholding it
    // would answer with nothing at all, which is worse than an honest "fare not published here".
    if (!keep.length) return { kept: all, dropped: 0 };
    return { kept: keep, dropped: all.length - keep.length };
  }
  // OWNER 8 Dec ("goibibo, makemytrip, sb kaha gaya wo compulsory hai"): a MANDATED seller-presence row carries no
  // price by design (Yatra's own feed is gated), and this gate was dropping it right after the presence builder
  // added it - which is why Yatra never appeared however the builder was configured. Presence rows survive here;
  // every other unpriced row is still dropped (NO PRICE, NO CARD).
  const isPresence = (o: any) => String(o?.attributes?.seller_presence || '') === 'true'
    || String(o?.id || '').startsWith('presence_');
  const kept = all.filter((o) => priceOfRow(o) > 0 || isPresence(o));
  return { kept, dropped: all.length - kept.length };
}

/**
 * OWNER 3 Nov (screenshot): the app header read "40 live offers · 8 sources verified" while the
 * SELLERS facet listed only two shops (OYO, EaseMyTrip). Both numbers were true in isolation and
 * together they were a lie: 8 sources DID answer the sweep, but after the date/city/price gates
 * only two of them still had a row in the answer. The header is drawn from
 * state.sourcesSucceeded, so the fix belongs on the server: verified sources must mean "sources
 * whose row you can actually see", for every vertical, without touching any UI copy.
 */
const SOURCE_ALIASES: Record<string, string> = {
  emt: 'easemytrip', easemytrip: 'easemytrip',
  mmt: 'makemytrip', makemytrip: 'makemytrip', mytrip: 'makemytrip',
  ixigo: 'ixigo', cleartrip: 'cleartrip', ct: 'cleartrip',
  yatra: 'yatra', goibibo: 'goibibo', agoda: 'agoda', oyo: 'oyo',
  booking: 'booking', bookingcom: 'booking', expedia: 'expedia', hotelscom: 'hotelscom',
  airbnb: 'airbnb', saffronstays: 'saffronstays', akbar: 'akbartravels',
  abhibus: 'abhibus', redbus: 'redbus', zingbus: 'zingbus', paytm: 'paytm',
  ola: 'ola', uber: 'uber', rapido: 'rapido', indrive: 'indrive', meru: 'meru',
  zomato: 'zomato', swiggy: 'swiggy', amazon: 'amazon', flipkart: 'flipkart',
  myntra: 'myntra', ajio: 'ajio', croma: 'croma', reliance: 'reliance', vijaysales: 'vijaysales',
};

function normalizeShopName(raw: unknown): string {
  return String(raw ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function canonicalShop(raw: unknown): string {
  const n = normalizeShopName(raw);
  return SOURCE_ALIASES[n] || n;
}

/** Distinct shops a user can actually see in these rows. */
export function distinctSellerCount(rows: any[]): number {
  const seen = new Set<string>();
  for (const row of rows || []) {
    const name = canonicalShop(row?.seller || row?.vendor || row?.provider || row?.shop || row?.brand || '');
    if (name) seen.add(name);
  }
  return seen.size;
}

/**
 * Keep only the sources that contributed a row still present in the answer.
 * Falls back to trimming the list to the visible shop count when the source ids and the row
 * seller names do not line up (never claims more sources than shops on screen).
 */
export function reconcileVerifiedSources(rows: any[], sourcesSucceeded: string[] | undefined): string[] {
  const declared = (sourcesSucceeded || []).map((s) => String(s));
  if (!rows || rows.length === 0) return [];
  const rowTokens = new Set<string>();
  for (const row of rows) {
    const direct = canonicalShop(row?.seller || row?.vendor || row?.provider || row?.shop || row?.brand || '');
    if (direct) rowTokens.add(direct);
  }
  const matched = declared.filter((id) => {
    const bare = id.replace(/^w_[a-z]+_/i, '');
    const token = canonicalShop(bare);
    if (!token) return false;
    if (rowTokens.has(token)) return true;
    for (const rt of rowTokens) {
      if (rt.length >= 3 && token.length >= 3 && (rt.includes(token) || token.includes(rt))) return true;
    }
    return false;
  });
  if (matched.length) return matched;
  const visible = distinctSellerCount(rows);
  return visible > 0 ? declared.slice(0, Math.min(declared.length, visible)) : [];
}
