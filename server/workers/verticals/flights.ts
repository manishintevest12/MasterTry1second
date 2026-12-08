/**
 * Flights worker (WORLDWIDE).
 * - w_flights_ixigo: REAL fares acquired from Ixigo's SSR search page (browserless
 *   curl_cffi + __NEXT_DATA__). Owner policy: Ixigo is a metasearch like us, used as
 *   an acquisition provider ONLY — the seller shown is the AIRLINE and the deeplink
 *   goes to the airline's own website, never to Ixigo.
 * - w_flights_openflights: which airlines fly <from> to <to> (real schedule data,
 *   open licence). Fares are never invented anywhere in this worker.
 */
import { registerVerticalWorker, type VerticalWorker } from '../verticalWorker';
import { loadOpenFlights, parseRoute } from '../parsers/openflights';
import { parseIxigoFlights, parseIxigoOffers, ixigoRouteTokens } from '../parsers/ixigoFlights';
import { rescueFetch, describeRescue } from '../../sources/rescueFetch';
import { akasaConfigured, akasaFetchLowFares, akasaMissingEnv } from '../parsers/akasaIbe';
import { newRawItem } from '../../sources/contract';
import { AcquisitionError } from '../../common/httpClient';
import { BOOKING_PROBE, bookingGate, bookingGateMessage } from '../parsers/bookingProbe';
import { parseEmtFareCalendar, emtFareItems } from '../parsers/emtFareCalendar';
import { emtEncrypt, parseEmtAirbus, emtAirbusItems } from '../parsers/emtAirbus';
import { resolveAirport, IATA } from '../../common/airportLookup';
import { kiwiSearch, kiwiItems } from '../parsers/kiwiFlights';
import { parseIndigoSearch, indigoItems, indigoWebFareCalendar, indigoDayFareItems } from '../parsers/indigoFlights';
import { aertripSearchUrl, aertripResultsUrl, aertripDeeplink, parseAertripSid, parseAertripJourneys, AERTRIP_GROUPS, AERTRIP_SELLER } from '../parsers/aertripFlights';
import { parseAkasaFareCalendar, akasaFareCalendarUrl, akasaDayFareItems, akasaHonestNoService } from '../parsers/akasaFlights';
import { parseBudgetAirCalendar, budgetAirCalendarUrl, budgetAirDayFareItems } from '../parsers/budgetAirFlights';
import {
  GOTOGATE_IN, FLIGHTNETWORK_IN, EtraveliBrandConfig, EtraveliFlight,
  etraveliSearchUrl, etraveliSearchBody, parseEtraveliFlights, etraveliFlightsItems,
} from '../parsers/etraveliFlights';
import { flightsMojoSearchBody, FLIGHTSMOJO_SEARCH_URL, FLIGHTSMOJO_RESEARCH_URL, parseFlightsMojoResearch, flightsMojoItems } from '../parsers/flightsMojo';
import { agodaSearchBody, AGODA_SEARCH_URL, agodaFlightsSrpUrl, parseAgodaFlights, agodaFlightsItems } from '../parsers/agodaFlights';
import { parseBookingFlights, bookingFlightsApiUrl, bookingFlightsSrpUrl } from '../parsers/bookingFlights';
import { parseViaFareCalendar, viaFareCalendarUrl, viaDayFareItems, parseViaSearchJourneys, viaSearchItems, viaSearchApiUrl, viaSearchRequestBody } from '../parsers/viaFlights';
import { parseYatraBatch, yatraTriggerUrl, yatraSrpUrl, yatraCalendarUrl, yatraCalendarItems, YATRA_SUPPLIERS } from '../parsers/yatraFlights';
import { parseGoibiboSsr, parseGoibiboSchedule, goibiboRouteUrl } from '../parsers/goibiboFlights';
import { parseGoibiboFareCalendar, goibiboDayFareItems, goibiboFareCalendarUrl, goibiboCalendarHeaders } from '../parsers/goibiboFareCalendar';
import { parseMmtFareCalendar, mmtFareCalendarUrl, mmtCalendarHeaders, mmtDayFareItems } from '../parsers/mmtFareCalendar';
import { parseAixLowFares, aixLowFaresUrl, aixLowFaresHeaders, aixLowFaresBody, aixDayFareItems } from '../parsers/aixLowFares';
import { aixTripStatusUrl, aixTripStatusHeaders, aixTripStatusBody, parseAixTripStatus, aixScheduledFareItems } from '../parsers/aixTripStatus';
import { spiceJetLowFareBody, spiceJetAvailabilityBody, spiceJetBaseHeaders, spiceJetTokenHeaders, spiceJetSearchUrl, parseSpiceJetLowFare, parseSpiceJetAvailability, spiceJetDayFareItems } from '../parsers/spiceJetDotRez';
import { airIndiaFaresBody, airIndiaFaresHeaders, AI_FARES_URL, parseAirIndiaFares, airIndiaDayFareItems } from '../parsers/airIndiaFares';
import { AI_SCHED_TOKEN_URL, AI_SCHED_URL, airIndiaSchedHeaders, airIndiaSchedQuery, airIndiaSchedSignature, parseAirIndiaSchedules, airIndiaScheduledFareItems } from '../parsers/airIndiaSchedule';
import { AA_HOME, allianceAirSearchBody, extractAaDataSchedule, parseAllianceAirSchedule, allianceAirFlightItems } from '../parsers/allianceAir';
import { fly91BookingUrl, fly91EventBody, fly91FormAction, parseFly91Results, fly91FlightItems } from '../parsers/fly91Ibe';
import { SL_HOME, SL_IBE_OVERRIDE, SL_IBE_SITE, SL_OVERRIDE_POST, slIsImpervaStub, slIdxxui, slOverrideBody, slEncFromOverridePage, parseSriLankanAvailability, sriLankanFlightItems } from '../parsers/sriLankanPlnext';
import { STAR_HOME, starAvailUrl, starValidDestinations, parseStarAirAvailability, starAirFlightItems } from '../parsers/starAirCrane';
import { SIA_HOME, SIA_CHAT_PAGE, SIA_CHAT_API, siaChatPrompt, siaChatBody, parseSiaChatStream, siaRouteInvalid, siaIsGated, siaFareItems } from '../parsers/singaporeAirChat';
import { QR_FARE_CALENDARS, QR_FLIGHT_OFFERS, qrHeaders, qrFareCalendarsBody, qrFlightOffersBody, parseQrFareCalendars, parseQrFlightOffers, qrFlightItems, qrCalendarItems } from '../parsers/qatarAirwaysNbx';
import { ekSearchRequestUrl, EK_GATE_MARKER, parseEmiratesSrp, ekFlightItems } from '../parsers/emiratesSrp';
import { CX_TSP_API, cxParams, cxDeeplink, parseCathayOfferFlights, parseCathayAirCalendar, cxFlightItems } from '../parsers/cathayTsp';
import { BA_GRANT_API, BA_CABIN_HELPER, baAvailabilityUrl, baAvailabilityBody, baIntegrityToken, baDeeplink, parseBaCabinHelper, parseBaAvailability, baFlightItems } from '../parsers/britishAirwaysPaa';
// SpiceJet dotREZ NSK token cache (idle timeout 10 min server-side; refresh at 8 min).
const sjTokenCache = new Map<string, { value: string; expires: number }>();

import { parseCleartripFlights, cleartripSearchUrl } from '../parsers/cleartripFlights';
import { EXPEDIA_FLIGHTS_QUERY } from '../parsers/expediaFlightsQuery';
import { parseExpediaFlights } from '../parsers/expediaFlights';
import { usdToInrRate } from '../../common/fxRates';
import { cffiFetch } from '../../common/curlCffiFetch';


const URL_AP = 'https://raw.githubusercontent.com/jpatokal/openflights/master/data/airports.dat';


/** Indian city short forms / IATA codes -> full city name.
 *  OWNER 7 Nov: he typed "delhi to mum" and every source was asked for a place called "mum", so the
 *  answer was 0-3 rows while the same route spelled out returns real fares. Route text is expanded
 *  here, before any source is called. Codes are only used when the whole token IS a code. */
const CITY_BY_CODE: Record<string, string> = {
  DEL: 'Delhi', BOM: 'Mumbai', BLR: 'Bengaluru', HYD: 'Hyderabad', MAA: 'Chennai', CCU: 'Kolkata',
  PNQ: 'Pune', AMD: 'Ahmedabad', JAI: 'Jaipur', GOI: 'Goa', LKO: 'Lucknow', NAG: 'Nagpur',
  IDR: 'Indore', STV: 'Surat', PAT: 'Patna', BHO: 'Bhopal', CJB: 'Coimbatore', COK: 'Kochi',
  GAU: 'Guwahati', IXC: 'Chandigarh', DED: 'Dehradun', ATQ: 'Amritsar', VNS: 'Varanasi',
  SXR: 'Srinagar', TRV: 'Thiruvananthapuram', VTZ: 'Visakhapatnam', IXM: 'Madurai',
  UDR: 'Udaipur', JDH: 'Jodhpur', IXR: 'Ranchi', RPR: 'Raipur', BBI: 'Bhubaneswar',
  IMF: 'Imphal', IXB: 'Siliguri', BDQ: 'Vadodara', RAJ: 'Rajkot', DXB: 'Dubai', SIN: 'Singapore',
  LHR: 'London', JFK: 'New York', BKK: 'Bangkok', KUL: 'Kuala Lumpur', DOH: 'Doha', AUH: 'Abu Dhabi',
};
/** Everyday short forms people actually type. */
const CITY_SHORT: Record<string, string> = {
  mum: 'Mumbai', bombay: 'Mumbai', del: 'Delhi', ndls: 'New Delhi', blr: 'Bengaluru', bangalore: 'Bengaluru',
  hyd: 'Hyderabad', madras: 'Chennai', cal: 'Kolkata', calcutta: 'Kolkata', bom: 'Mumbai',
  pnq: 'Pune', amd: 'Ahmedabad', idr: 'Indore', bho: 'Bhopal', nag: 'Nagpur', goi: 'Goa',
};

export function expandCityToken(token: string): string {
  const t = token.trim();
  if (!t) return t;
  if (/^[A-Za-z]{3}$/.test(t)) {
    const code = CITY_BY_CODE[t.toUpperCase()];
    if (code) return code;
  }
  const short = CITY_SHORT[t.toLowerCase()];
  if (short) return short;
  // "goa" is a real city name that is also a 3-letter word: capitalise it, never drop it.
  if (/^[a-z]{3,}$/.test(t) && Object.values(CITY_BY_CODE).some((c) => c.toLowerCase() === t.toLowerCase())) {
    return Object.values(CITY_BY_CODE).find((c) => c.toLowerCase() === t.toLowerCase()) || t;
  }
  return t;
}

/** "Indore (IDR) to Delhi (DEL) on 20 oct", "patna to delhi flight", "DEL → BOM" -> clean city names (codes stripped). */
export function routeFromQuery(raw: string): { from: string; to: string; fromCode?: string; toCode?: string } | null {
  // Normalise bare trailing IATA codes ("indore idr to delhi del") into the "City (IDR)" form.
  // A 3-letter token after a city word is a typed IATA code: UPPERCASE always
  // counts ("dubai DXB to london LHR", any world airport); lowercase only when
  // it is a KNOWN code ("indore idr to delhi del" — lowercase words are not
  // trusted as codes because they can be ordinary words).
  const KNOWN_CODES = new Set(['DEL','BOM','BLR','HYD','MAA','CCU','PNQ','AMD','JAI','GOI','LKO','NAG','IDR','STV','PAT','BHO','CJB','COK','GAU','IXC','DED','ATQ','VNS','SXR','TRV','VTZ','IXM','UDR','JDH','IXR','RPR','BBI','IMF','IXL','IXB','IXU','IXE','BDQ','RAJ','IXJ','IXD','GOP','JRG','DIB','TEZ','KNU','MYQ','HBX','IXG','KLH','ISK','SAG','TIR','DXB','SIN','LHR','JFK','BKK','KUL','DOH','AUH','SHJ']);
  raw = raw.replace(/\b([a-zA-Z][a-zA-Z.]{2,})\s+([A-Za-z]{3})\b(?!\s*\))/g, (full, city, code) => {
    if (/^(to|from|and|the|via)$/i.test(city)) return full;
    const up = code.toUpperCase();
    if (code === code.toUpperCase() || KNOWN_CODES.has(up)) return `${city} (${up})`;
    return full;
  });
  const m = raw.match(/([a-zA-Z][a-zA-Z\s.]{1,28}?(?:\s*\([A-Za-z]{3}\))?)\s+(?:to|→|->|-)\s+([a-zA-Z][a-zA-Z\s.]{1,28}(?:\s*\([A-Za-z]{3}\))?)/);
  if (!m) return null;
  const codeOf = (s: string) => s.match(/\(([A-Za-z]{3})\)/)?.[1]?.toUpperCase();
  const clean = (s: string) => s
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(flight|flights|ticket|tickets|air|fly|from|cheapest|cheap|direct|return|one-way|oneway|round trip|airport)\b/gi, ' ')
    .replace(/\b(on|for|tomorrow|today|tonight|night|morning|evening|at)\b.*$/i, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b.*$/i, ' ')
    .replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b.*$/, ' ')
    .replace(/,.*$/, '').replace(/\s+/g, ' ').trim();
  // Abbreviations / bare IATA codes become real city names before any source is asked.
  const from = expandCityToken(clean(m[1]));
  const to = expandCityToken(clean(m[2]));
  if (!from || !to) return null;
  const codeFor = (raw: string, city: string) =>
    codeOf(raw) || Object.keys(CITY_BY_CODE).find((c) => CITY_BY_CODE[c].toLowerCase() === city.toLowerCase());
  return { from, to, fromCode: codeFor(m[1], from), toCode: codeFor(m[2], to) };
}

/** Expedia flights live search (flights-shopping-pwa GraphQL, browserless):
 *  1. GET the Flights-Search SRP with safari impersonation (primes Akamai cookies
 *     + DUAID; chrome TLS is sampled/429 from datacenter IPs).
 *  2. POST /graphql with the EXACT FlightsSearchResultsLoadedQuery document the
 *     PWA ships (237 fragments, see parsers/expediaFlightsQuery.ts).
 *  Expedia is the price-owning OTA: seller = Expedia, deeplink = expedia.com.
 *  USD fares convert to INR via the live fxRates module (never a guessed rate). */
async function expediaFlightsSearch(ctx: any, rt: { from: string; to: string; fromCode?: string; toCode?: string }, dIso: string): Promise<any[]> {
  const from = rt.fromCode || IATA[rt.from.toLowerCase().trim()] || null;
  const to = rt.toCode || IATA[rt.to.toLowerCase().trim()] || null;
  if (!from || !to) return []; // unknown city — honest skip
  const srpUrl = `https://www.expedia.com/Flights-Search?flight-type=oneway&from-date=${dIso}` +
    `&from=${encodeURIComponent(`${rt.from} (${from})`)}&to=${encodeURIComponent(`${rt.to} (${to})`)}&search-type=arsed&mode=search`;
  let cookies: Record<string, string> | undefined;
  // Self-healing retry ladder (owner 21 Oct rule): the SRP edge rate-limits
  // per TLS fingerprint + IP. Ladder: safari -> (2s pause) chrome ->
  // safari/HTTP1.1, stopping at the first definitive non-429 answer. A 429 on
  // every rung stays an honest ACCESS_CHALLENGE (presence row + challenge
  // backoff ladder take over), never fabricated rows.
  const primeAttempts: Array<{ label: string; opts: any }> = [
    { label: 'safari-h2', opts: { impersonate: 'safari', timeoutMs: 30_000, returnCookies: true, headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' } } },
    { label: 'chrome-h2', opts: { impersonate: 'chrome', timeoutMs: 30_000, returnCookies: true, headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' } } },
    { label: 'safari-h1', opts: { impersonate: 'safari', timeoutMs: 30_000, returnCookies: true, httpVersion: '1.1' as const, headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' } } },
  ];
  let primed: any;
  for (const a of primeAttempts) {
    try {
      primed = await cffiFetch(srpUrl, { ...a.opts, cookies });
      if (primed.status !== 429) break; // definitive answer
    } catch {
      primed = undefined; // transport error — try the next rung
    }
    if (a !== primeAttempts[primeAttempts.length - 1]) await new Promise((res) => setTimeout(res, 2_000));
  }
  if (!primed) throw new AcquisitionError('SERVER_ERROR', 'expedia.com SRP unreachable on all ladder rungs (transport errors)');
  cookies = primed.cookies || cookies;
  if (primed.status === 429 || (primed.status === 200 && /Bot or Not\?/.test(primed.body.slice(0, 4000)))) {
    throw new AcquisitionError('ACCESS_CHALLENGE', `expedia.com SRP edge returned a bot challenge (HTTP ${primed.status})`, primed.status);
  }
  if (primed.status !== 200) throw new AcquisitionError('SERVER_ERROR', `expedia.com SRP HTTP ${primed.status}`, primed.status);
  const duaid = (primed.body.match(/"duaid":"([0-9a-f-]{36})"/) || [])[1] || cookies?.DUAID || '';
  const y = +dIso.slice(0, 4), mo = +dIso.slice(5, 7), da = +dIso.slice(8, 10);
  const payload = JSON.stringify({
    operationName: 'FlightsSearchResultsLoadedQuery',
    query: EXPEDIA_FLIGHTS_QUERY,
    variables: {
      context: { currency: 'USD', device: { type: 'DESKTOP' }, eapid: 0, identity: { authState: 'ANONYMOUS', duaid }, locale: 'en_US', privacyTrackingState: 'CAN_TRACK', siteId: 1, tpid: 1 },
      journeyCriteria: [{ departureDate: { day: da, month: mo, year: y }, destination: to, origin: from }],
      travelerDetails: [{ ages: null, count: 1, travelerType: 'ADULT' }],
      searchPagination: { startingIndex: 0, size: 50 },
    },
  });
  const r = await cffiFetch('https://www.expedia.com/graphql', {
    method: 'POST', impersonate: 'safari', timeoutMs: 45_000, cookies, body: payload,
    headers: {
      'Content-Type': 'application/json', Accept: '*/*', Origin: 'https://www.expedia.com', Referer: srpUrl,
      'client-info': 'flights-shopping-pwa,f658986df5e0a55d154dc12eef2e7d34978e8f73,us-west-2',
      'x-page-id': 'page.Flights-Search,F,20',
    },
  });
  if (r.status === 429) throw new AcquisitionError('ACCESS_CHALLENGE', 'expedia.com flights GraphQL edge returned a bot challenge (HTTP 429)', 429);
  if (r.status !== 200) throw new AcquisitionError('SERVER_ERROR', `expedia.com flights GraphQL HTTP ${r.status}: ${r.body.slice(0, 160)}`, r.status);
  const fx = await usdToInrRate(); // live USD->INR; null => keep USD as listed (never a guessed rate)
  const items = parseExpediaFlights(r.body, ctx.source, { from: rt.from, to: rt.to, fromCode: from, toCode: to }, dIso, srpUrl, fx);
  if (!items.length) throw new AcquisitionError('EMPTY_RESPONSE', `expedia.com GraphQL returned no priced flight listings for ${from}-${to} on ${dIso}`);
  return items;
}


/** Shared Etraveli brand search (Gotogate/FlightNetwork IN storefronts). */
async function etraveliBrandSearch(ctx: any, brand: EtraveliBrandConfig): Promise<any[]> {
  const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
  const rt = routeFromQuery(raw);
  if (!rt) return [];
  const fromA = await resolveAirport(rt.from, rt.fromCode);
  const toA = await resolveAirport(rt.to, rt.toCode);
  const from = fromA.code; const to = toA.code;
  if (!from || !to) return []; // unknown city — honest skip
  const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
    ? ctx.query.travelDates.depart
    : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const headers = {
    'Content-Type': 'application/json', 'Accept': 'application/json',
    'Origin': `https://${brand.host}`, 'Referer': `https://${brand.host}/`,
  };
  const collected: EtraveliFlight[] = [];
  let searchPath: string | undefined;
  // up to 4 pages (40 rows) via offset pagination; stop when a page runs dry
  for (const page of [0, 1, 2, 3]) {
    const offset = page * 10;
    let r;
    try {
      r = await cffiFetch(etraveliSearchUrl(brand.host), {
        method: 'POST', impersonate: 'chrome', timeoutMs: 15_000,
        headers, body: JSON.stringify(etraveliSearchBody(brand, from, to, dep, offset)),
      });
    } catch (e: any) {
      if (page === 0) throw new AcquisitionError('SERVER_ERROR', `${brand.brand} SearchOnResultPage unreachable: ${String(e?.message || e)}`);
      break; // partial pages ship
    }
    if (r.status === 403 || r.status === 429) {
      throw new AcquisitionError(r.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED', `${brand.brand} edge-blocked (HTTP ${r.status}).`, r.status);
    }
    if (r.status !== 200) {
      if (page === 0) throw new AcquisitionError('SERVER_ERROR', `${brand.brand} HTTP ${r.status}: ${(r.body || '').replace(/\s+/g, ' ').slice(0, 160)}`, r.status);
      break;
    }
    let json: unknown;
    try { json = JSON.parse(r.body); } catch {
      if (page === 0) throw new AcquisitionError('EMPTY_RESPONSE', `${brand.brand} returned non-JSON (HTTP ${r.status}).`, r.status);
      break;
    }
    const { flights, flightsCount, searchPath: sp, error } = parseEtraveliFlights(json);
    if (error && page === 0) throw new AcquisitionError('EMPTY_RESPONSE', `${brand.brand} graphql error: ${error}`);
    searchPath = sp || searchPath;
    collected.push(...flights);
    if (flights.length === 0 || collected.length >= (flightsCount || collected.length)) break;
  }
  if (collected.length === 0) return []; // honest no-service; circuit stays closed
  return etraveliFlightsItems(collected, brand, ctx.source, rt, from, to, dep, searchPath);
}

export const flightsWorker: VerticalWorker = {
  vertical: 'flights',
  tasks: [
    {
      // EaseMyTrip AirBus_New flight search (reverse-engineered from EMT's public
      // Angular bundles): token flow GIT->GUT, then one POST returns EVERY flight
      // on the route/date with real INR fares. Works for ANY world route (EMT's
      // engine sells foreign carriers too). Seller = EaseMyTrip — the website
      // selling the ticket (owner policy 15 Oct: seller is the selling site,
      // never the operating airline); deeplink = EMT's own search page. The old
      // fare calendar stays as fallback when the search API is unavailable.
      sourceId: 'w_flights_emt',
      name: 'Flights worker: per-flight live fares via EMT search API (worldwide, seller = EaseMyTrip)',
      priority: 14,
      maxPerMinute: 2,
      timeoutMs: 40_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const from = fromA.code; const to = toA.code;
        if (!from || !to) return []; // unknown city — honest skip (worldwide resolver found nothing)
        const dIso = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const wantDate = dIso.split('-').reverse().join('/');
        // --- token flow (all constants are in EMT's public SearchJS.js) ---
        let stk = '';
        try {
          const rGit = await cffiFetch('https://gi.easemytrip.com/etm/api/etoken/GIT', {
            impersonate: 'chrome', timeoutMs: 10_000, method: 'POST', body: '{}',
            headers: {
              'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json',
              Origin: 'https://www.easemytrip.com', Referer: 'https://www.easemytrip.com/flight-search/listing',
              ATK: 'c0ruxuOD/XqyNXB3kRAqvRUliyqhyFOOUwgDTCP1tLx09TRNEbblvRQLgfPz2ivf',
            },
          });
          const git = JSON.parse(rGit.body || '{}');
          if (!git.ITK || !git.b) throw new Error('GIT token missing');
          const autk = emtEncrypt(`EMT|EMTWvggk6zYLVynBA56C3aNn4HLREMHV9bEP9Q|${git.b}|${git.ITK}`);
          const rGut = await cffiFetch('https://gi.easemytrip.com/etm/api/etoken/GUT', {
            impersonate: 'chrome', timeoutMs: 10_000, method: 'POST',
            body: JSON.stringify({ UserName: 'EMT', ITK: emtEncrypt(git.ITK), IP: emtEncrypt(git.b) }),
            headers: {
              'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json',
              Origin: 'https://www.easemytrip.com', Referer: 'https://www.easemytrip.com/flight-search/listing',
              autk,
            },
          });
          const gut = JSON.parse(rGut.body || '{}');
          if (!gut.STK) throw new Error('GUT STK missing');
          stk = gut.STK;
        } catch (e: any) {
          // fall through to the fare-calendar fallback below
          stk = '';
        }
        if (stk) {
          const traceId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          const body = JSON.stringify({
            org: from, dept: to, deptDT: dIso, arrDT: '',
            adt: 1, chd: 0, inf: 0, isDomestic: true, isOneway: true,
            airline: 'Any', Cabin: 3, currCode: 'INR', appType: 1,
            isSingleView: false, ResType: 2, userid: '', IsDoubelSeat: false,
            IsArmedForce: false, IsFareFamily: false, IsNBA: false,
            CouponCode: '', AgentCode: '', IsWLAPP: false, serviceid: 'EMTSERVICE',
            serviceDepatment: '', IpAddress: '', LoginKey: '', UUID: '',
            TKN: stk, TraceId: traceId, queryname: traceId,
          });
          const r = await cffiFetch('https://flightservice-node.easemytrip.com/AirAvail_Lights/AirBus_New', {
            impersonate: 'chrome', timeoutMs: 30_000, method: 'POST', body,
            headers: {
              'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json',
              Origin: 'https://www.easemytrip.com', Referer: 'https://www.easemytrip.com/flight-search/listing',
            },
          });
          if (r.status === 403 || r.status === 429) {
            throw new AcquisitionError(r.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED', `EMT search API blocked: HTTP ${r.status}`, r.status);
          }
          if (r.status === 200) {
            let flights: ReturnType<typeof parseEmtAirbus> = [];
            try { flights = parseEmtAirbus(r.body); } catch { flights = []; }
            const items = emtAirbusItems(flights, ctx.source, { from: rt.from, to: rt.to }, from, to, dIso, fromA.country, toA.country);
            if (items.length) return items;
          }
        }
        // --- fallback: fare calendar (route-level cheapest fare) ---
        const body = JSON.stringify({ CalKey_: `${from}_${to}_rdate__${wantDate}_` });
        const r = await cffiFetch('https://flightservice-seo.easemytrip.com/EmtAppService/FareCalendar/FillCalendarDataByMonth', {
          impersonate: 'chrome', timeoutMs: 25_000, method: 'POST', body,
          headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: 'https://www.easemytrip.com', Referer: 'https://www.easemytrip.com/' },
        });
        if (r.status !== 200) throw new AcquisitionError('SERVER_ERROR', `EMT fare calendar HTTP ${r.status}`);
        const fares = parseEmtFareCalendar(r.body, wantDate);
        if (!fares.length) throw new AcquisitionError('EMPTY_RESPONSE', 'EMT returned no fares for this route (search API and calendar both empty)');
        const items = emtFareItems(fares, ctx.source, { from: rt.from, to: rt.to }, wantDate, from, to);
        if (!items.length) throw new AcquisitionError('EMPTY_RESPONSE', 'EMT had no fare with a known Indian carrier for this route');
        return items;
      },
    },
    {
      // Ixigo SSRs the flight search page: __NEXT_DATA__ ships up to 100
      // real flight entries for the date (airline, flight number, total
      // fare, times, stops). Any world city works (IATA tokens resolved
      // globally). Seller = Ixigo, the ticket-selling website.
      sourceId: 'w_flights_ixigo',
      name: 'Flights worker: real fares via Ixigo SSR (worldwide, seller = Ixigo)',
      priority: 1,
      maxPerMinute: 6,
      timeoutMs: 35_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const dep = ctx.query?.travelDates?.depart && /\d{4}-\d{2}-\d{2}/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        // Ixigo route slugs: IATA-first; %20 in city names 404s (regression, 14 Oct 2026).
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const { fromTok, toTok, alts } = ixigoRouteTokens(rt.from, rt.to, fromA.code || rt.fromCode, toA.code || rt.toCode, IATA);
        const url = `https://www.ixigo.com/search/flight/${fromTok}/${toTok}/${dep}/1/0`;
        let res = await cffiFetch(url, { impersonate: 'chrome', timeoutMs: 30_000 });
        if (res.status === 403 || res.status === 429) {
          throw new AcquisitionError(res.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED', `Ixigo blocked: ${res.status}`, res.status);
        }
        // Retry alternate origin slugs before giving up (underscore / hyphen / IATA).
        if (res.status === 404) {
          for (const altFrom of alts) {
            const r2 = await cffiFetch(`https://www.ixigo.com/search/flight/${altFrom}/${toTok}/${dep}/1/0`, { impersonate: 'chrome', timeoutMs: 30_000 });
            if (r2.status === 200) { res = r2; break; }
          }
        }
        if (res.status !== 200) throw new AcquisitionError('SERVER_ERROR', `Ixigo HTTP ${res.status}`, res.status);
        const m = res.body.match(/<script id="__NEXT_DATA__"[^>]*>(\{[\s\S]*?\})<\/script>/);
        if (!m) throw new AcquisitionError('MALFORMED_RESPONSE', 'Ixigo SRP carried no __NEXT_DATA__');
        let next: any;
        try { next = JSON.parse(m[1]); } catch { throw new AcquisitionError('MALFORMED_RESPONSE', 'Ixigo __NEXT_DATA__ not valid JSON'); }
        // Owner 24 Oct route guard: only itineraries that really run
        // from->to survive (mixed-route inventory is skipped honestly).
        const flights = parseIxigoFlights(next, fromA.code || rt.fromCode, toA.code || rt.toCode);
        if (flights.length === 0) throw new AcquisitionError('EMPTY_RESPONSE', 'Ixigo SRP had no priced flights');
        return parseIxigoOffers(flights, ctx.source, rt.from, rt.to, dep, url, IATA);
      },
    },
    {
      // Expedia flights (flights-shopping-pwa GraphQL): the SRP app POSTs
      // FlightsSearchResultsLoadedQuery to /graphql — we replay the exact
      // document the PWA ships (73KB, all fragments) after priming the SRP
      // with safari TLS. Real per-flight USD fares converted honestly via
      // live FX. Expedia is the price-owning OTA: seller = Expedia and the
      // deeplink goes to expedia.com (owner deeplink policy), with a
      // data_note crediting where the fare was observed.
      sourceId: 'w_flights_expedia',
      name: 'Flights worker: Expedia live fares (flights-shopping-pwa GraphQL)',
      priority: 8,
      maxPerMinute: 2,
      timeoutMs: 50_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const dIso = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const rt2 = { ...rt, fromCode: (await resolveAirport(rt.from, rt.fromCode)).code || rt.fromCode, toCode: (await resolveAirport(rt.to, rt.toCode)).code || rt.toCode };
        return expediaFlightsSearch(ctx, rt2, dIso);
      },
    },
    {
      // Kiwi.com flights (umbrella/v2 GraphQL, cracked 15 Oct 2026 — no auth,
      // ~800ms, INR prices, works for ANY world route). Seller = Kiwi.com, the
      // ticket-selling website; operating airline stays in title/brand per owner
      // policy. Deeplink = Kiwi's per-itinerary booking URL (its own token).
      // OWNER 10 Nov ("flight ... mai booking.com ka source bnao"): Booking.com as a SOURCE.
      // It is registered as a monitored probe, not a parser, because Booking.com serves our egress a
      // 202 with zero bytes (measured 10 Nov). The source is honest by construction: it raises
      // ACCESS_CHALLENGE so the proxy rotation/backoff keeps retrying, and it can never emit a row
      // without a price (No Price, No Card). Its CJ affiliate exit is already live for the day it opens.
      sourceId: 'w_flights_booking',
      name: 'Flights worker: Booking.com Flights (monitored probe - bot wall)',
      priority: 20,
      maxPerMinute: 2,
      timeoutMs: 20_000,
      run: async () => {
        // Owner 10 Nov: a refusing partner must still be reached, so the probe walks the rescue
        // ladder (direct -> our relay -> ScraperAPI -> reader) before it reports the wall.
        const rr = await rescueFetch(BOOKING_PROBE.flights, { timeoutMs: 15_000, minHtmlBytes: 5000 });
        const r = { status: rr.status, body: rr.body } as any;
        if (!rr.exhausted && rr.body.length >= 5000) throw new AcquisitionError('EMPTY_RESPONSE', `Booking.com flights answered via ${rr.via} but no fare parser is captured yet (${describeRescue(rr)})`);
        const gate = bookingGate(r.status, r.body);
        if (gate !== 'ok') throw new AcquisitionError(gate === 'access_challenge' ? 'ACCESS_CHALLENGE' : 'EMPTY_RESPONSE', bookingGateMessage('flights', r.status, gate), r.status);
        throw new AcquisitionError('EMPTY_RESPONSE', 'Booking.com Flights answered 200 but exposed no machine-readable fare payload; needs the partner API to become a priced source.');
      },
    },
    {
      // OWNER 10 Nov ("IndiGo/Akasa ki fare API capture karo"): Akasa's own IBE feed, captured from their
      // production bundle. Endpoint + payload are exact; access needs an authorised Cognito bearer token
      // (AKASA_BEARER) because the host answers a plain nginx 403 to our egress and to every rescue rung.
      // Until the token exists this source reports exactly that instead of an empty "no results".
      sourceId: 'w_flights_akasa_ibe',
      name: 'Flights worker: Akasa Air IBE lowest fares (captured endpoint, needs AKASA_BEARER)',
      priority: 9,
      maxPerMinute: 4,
      timeoutMs: 20_000,
      run: async (ctx) => {
        if (!akasaConfigured()) {
          throw new AcquisitionError('CAPABILITY_UNAVAILABLE',
            `Akasa IBE needs ${akasaMissingEnv().join(', ')}: the endpoint (prod-bl.qp.akasaair.com/api/ibe/availability/v2/search) answers 403 to our egress and requires an authorised Cognito bearer token.`);
        }
        const route = routeFromQuery(String(ctx.query.rawQuery || ctx.query.entityName || ''));
        if (!route?.fromCode || !route?.toCode) return [];
        const day = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        let fares: Awaited<ReturnType<typeof akasaFetchLowFares>> = [];
        try {
          fares = await akasaFetchLowFares({ origin: route.fromCode, destination: route.toCode, startDate: day, endDate: day });
        } catch (e: any) {
          const msg = String(e?.message || e);
          if (msg.includes('AKASA_EDGE_403')) throw new AcquisitionError('ACCESS_CHALLENGE', 'Akasa IBE edge-blocked (403) for this egress; token present but the host refuses our IPs.');
          if (msg.includes('AKASA_BEARER_NOT_CONFIGURED')) throw new AcquisitionError('CAPABILITY_UNAVAILABLE', 'AKASA_BEARER missing');
          throw new AcquisitionError('MALFORMED_RESPONSE', `Akasa IBE failed: ${msg.slice(0, 140)}`);
        }
        const forDay = fares.filter((f) => f.date === day);
        return forDay.slice(0, 3).map((f) => newRawItem(ctx.source, {
          title: `Akasa Air lowest fare ${route.fromCode} to ${route.toCode} on ${f.date}`,
          price: f.price,
          currency: 'INR',
          seller: 'Akasa Air',
          sellerUrl: `https://www.akasaair.com/`,
          availability: 'in_stock',
          travel: { route: `${route.from.toLowerCase()} to ${route.to.toLowerCase()}`, date: f.date },
          attributes: {
            ...(f.taxesAndFees ? { taxes_and_fees: String(f.taxesAndFees) } : {}),
            ...(f.available ? { seats_listed: String(f.available) } : {}),
            price_scope: `lowest fare published by Akasa for ${f.date} (not a specific flight)`,
            via: 'akasa_ibe',
          },
          evidence: {
            sourceUrl: `https://www.akasaair.com/flights`,
            sourceReference: `akasa-ibe:${route.fromCode}-${route.toCode}-${f.date}`,
            rawFingerprint: '',
            extractedFields: ['title', 'price'],
          },
        }));
      },
    },
    {
      sourceId: 'w_flights_kiwi',
      name: 'Flights worker: Kiwi.com worldwide live fares (seller = Kiwi.com)',
      priority: 12,
      maxPerMinute: 2,
      timeoutMs: 40_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const from = fromA.code; const to = toA.code;
        if (!from || !to) return []; // unknown city — honest skip
        const dIso = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const res = await kiwiSearch(from, to, dIso);
        if (res === null) throw new AcquisitionError('ACCESS_CHALLENGE', `kiwi.com graphql HTTP 403/429 for ${from}-${to} on ${dIso}`, 403);
        const items = kiwiItems(res.itineraries, ctx.source, { from: rt.from, to: rt.to }, from, to, dIso);
        if (!items.length) throw new AcquisitionError('EMPTY_RESPONSE', `kiwi.com returned no itineraries departing ${from}-${to} on ${dIso} (search total ${res.total})`);
        return items;
      },
    },
    // ---- Owner-mandated flights sources: attempted live on every search, honestly reported ----
    {
      // MMT LIVE (21 Oct 2026): the SRP HTML + search-stream-dt SSE remain
      // Akamai sensor-gated from datacenter IPs (6B stub / 403), but
      // flights-cb.makemytrip.com/api/fareCalendar is OPEN browserless and
      // returns a full-year per-date lowest-fare calendar with the cheapest
      // airline named per date (verified: BOM-DEL 28 Oct 2026 "₹ 6,638" IndiGo,
      // 364 date keys). Same honest calendar pattern as Via.com/Akasa workers.
      // The SSE per-flight recipe (search-stream-dt + X-Cb-Preauth from SRP
      // window.__PRE_AUTH__, 17 Oct recon) stays documented here for the day a
      // clean IP mints the preauth; the calendar already delivers real MMT
      // fares today. Self-healing: a 403/edge-block here is reported honestly.
      sourceId: 'w_flights_makemytrip',
      name: 'Flights worker: MakeMyTrip fare calendar (flights-cb API)',
      priority: 15,
      maxPerMinute: 4,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const depCompact = dep.replace(/-/g, '');
        const url = mmtFareCalendarUrl(fromA.code, toA.code, depCompact);
        const r = await cffiFetch(url, { impersonate: 'chrome', timeoutMs: 25_000, headers: mmtCalendarHeaders(fromA.code, toA.code, depCompact) });
        if (r.status === 403 || r.status === 429) {
          throw new AcquisitionError('ACCESS_CHALLENGE', `MMT fare-calendar edge-blocked from this IP (HTTP ${r.status}). SRP SSE recipe ready: search-stream-dt + X-Cb-Preauth (17 Oct recon).`, r.status);
        }
        if (r.status !== 200) throw new AcquisitionError('SERVER_ERROR', `MMT fare-calendar HTTP ${r.status}`, r.status);
        const fares = parseMmtFareCalendar(r.body);
        if (!fares.length) throw new AcquisitionError('EMPTY_RESPONSE', `MMT fare-calendar returned no fares for ${fromA.code}-${toA.code}`);
        return mmtDayFareItems(fares, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
      },
    },
    {
      // Air India Express LIVE (24 Oct 2026): the airline's own Azure APIM
      // gateway exposes a Navitaire low-fare calendar that is OPEN browserless
      // with just the public web subscription key — no guest JWT chain needed
      // (the v4/fsa per-flight search stays auth-gated; its recipe is documented
      // in parsers/aixLowFares.ts for the day we mint the token). Verified live:
      // DEL-BOM 31 per-date entries, real INR fares, seats-available counts.
      // Same honest calendar pattern as the MMT/Via/Akasa workers: exact-date
      // fare when published, else clearly-labelled cheapest upcoming date; a
      // noFlights/soldOut date never becomes an offer.
      sourceId: 'w_flights_aix',
      name: 'Flights worker: Air India Express fare calendar (airline API)',
      priority: 14,
      maxPerMinute: 4,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const start = new Date().toISOString().slice(0, 10);
        const end = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
        // Self-healing ladder (owner rule 21 Oct): the APIM edge can tarpit the
        // first POST (stream resets from datacenter IPs). chrome-h2 -> chrome
        // HTTP/1.1 -> safari, so a transient reset never drops AIX fares.
        let body = '';
        let status = 0;
        const lastErr: string[] = [];
        const aixPayload = aixLowFaresBody(fromA.code, toA.code, start, end);
        for (const a of [
          { label: 'chrome-h2', opts: { impersonate: 'chrome', timeoutMs: 22_000, headers: aixLowFaresHeaders(), httpVersion: undefined } },
          { label: 'chrome-h1', opts: { impersonate: 'chrome', timeoutMs: 20_000, headers: aixLowFaresHeaders(), httpVersion: '1.1' as const } },
          { label: 'safari-h2', opts: { impersonate: 'safari17_0', timeoutMs: 20_000, headers: aixLowFaresHeaders(), httpVersion: undefined } },
        ]) {
          try {
            const r = await cffiFetch(aixLowFaresUrl(), { method: 'POST', body: aixPayload, ...a.opts });
            body = r.body || '';
            status = r.status;
            if (status > 0 && status !== 429 && status < 500) break; // definitive answer
            lastErr.push(`${a.label}: HTTP ${status}`);
          } catch (e: any) {
            lastErr.push(`${a.label}: ${String(e?.message || e).slice(0, 100)}`);
            status = 0;
          }
        }
        if (status === 0) throw new AcquisitionError('SERVER_ERROR', `Air India Express fare-calendar unreachable after 3 attempts (${lastErr.join(' | ')})`);
        if (status === 401 || status === 403) {
          throw new AcquisitionError('ACCESS_CHALLENGE', `Air India Express fare-calendar access challenge (HTTP ${status})`, status);
        }
        if (status === 429) {
          throw new AcquisitionError('RATE_LIMITED', 'Air India Express fare-calendar rate-limited this IP', 429);
        }
        if (status !== 200) throw new AcquisitionError('SERVER_ERROR', `Air India Express fare-calendar HTTP ${status}`, status);
        const fares = parseAixLowFares(body);
        if (!fares.length) throw new AcquisitionError('EMPTY_RESPONSE', `Air India Express fare-calendar returned no fares for ${fromA.code}-${toA.code}`);
        // Schedule-enrichment (24 Oct discovery, self-healing by design): the
        // airline's PUBLIC flight-status API (b2c-flightstatus/v2/flight/trip-status)
        // publishes per-flight numbers + local dep/arr times for a route+date with
        // no auth/reCAPTCHA. Best-effort: any failure here just falls back to the
        // plain date-level fare row — the fare row is never lost, times are never
        // invented. Only enrich when the fare calendar has an EXACT fare for the
        // requested date (a 'cheapest upcoming' fallback date with a different
        // day's schedule would mislabel the flight).
        const sellable = fares.filter((f) => !f.noFlights && !f.soldOut);
        const exactFare = sellable.find((f) => f.dt === dep);
        if (exactFare) {
          try {
            for (const a of ['chrome', 'safari17_0']) {
              try {
                const tr = await cffiFetch(aixTripStatusUrl(), {
                  method: 'POST',
                  impersonate: a,
                  timeoutMs: 12_000,
                  headers: aixTripStatusHeaders(),
                  body: aixTripStatusBody(fromA.code, toA.code, dep),
                });
                if (tr.status === 200) {
                  const flights = parseAixTripStatus(tr.body || '[]', dep);
                  if (flights.length) {
                    return aixScheduledFareItems(flights, exactFare, ctx.source, rt.from, rt.to, fromA.code, toA.code);
                  }
                  break; // healthy answer, no schedule published -> plain fare row
                }
              } catch {
                // next rung
              }
            }
          } catch {
            // schedule enrichment is best-effort; fall through to the fare row
          }
        }
        return aixDayFareItems(fares, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
      },
    },
    {
      // SpiceJet LIVE (24 Oct 2026): www.spicejet.com is a Navitaire dotREZ
      // backend. Browser-assisted discovery (Puppeteer) captured the search
      // page's XHRs; the production recipe replays them browserless with
      // curl_cffi: (1) POST /api/v1/token with authorization:"null" + os:web
      // mints a fresh dotREZ NSK JWT (idle timeout 10 min, cached 8 min);
      // (2) POST /api/v2/search/lowfare returns a ~7-day INR fare calendar;
      // (3) POST /api/v3/search/availability adds real flight metadata
      // (carrier "SG 612", times, duration) but no prices. The edge 403s
      // minimal header sets — the FULL Chrome header set (os, sec-fetch-*,
      // priority, CleverTap cookie) is required. Verified live browserless
      // 24 Oct: DEL-BOM 28 Oct = SG 612 19:20->21:40, calendar total
      // incl. taxes. Ladder chrome -> safari -> chrome-h1 for self-healing.
      sourceId: 'w_flights_spicejet',
      name: 'Flights worker: SpiceJet dotREZ fare calendar (airline API)',
      priority: 14,
      maxPerMinute: 4,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const ref = spiceJetSearchUrl(fromA.code, toA.code, dep);

        // --- Step 1: dotREZ NSK token (module cache, 8 min; idle timeout is 10 min server-side).
        let token = '';
        const cached = sjTokenCache.get('token');
        if (cached && cached.expires > Date.now()) {
          token = cached.value;
        } else {
          let tBody = '';
          let tStatus = 0;
          const tErr: string[] = [];
          for (const a of ['chrome', 'safari17_0', 'chrome']) {
            try {
              const r = await cffiFetch(`${'https://www.spicejet.com'}/api/v1/token`, {
                method: 'POST',
                impersonate: a,
                timeoutMs: 18_000,
                headers: spiceJetTokenHeaders(),
                body: '{}',
              });
              tBody = r.body || '';
              tStatus = r.status;
              if (tStatus === 200) break;
              tErr.push(`${a}: HTTP ${tStatus}`);
            } catch (e: any) {
              tErr.push(`${a}: ${String(e?.message || e).slice(0, 90)}`);
            }
          }
          if (tStatus !== 200) {
            throw new AcquisitionError('ACCESS_CHALLENGE', `SpiceJet token endpoint failed (HTTP ${tStatus}: ${tErr.join(' | ')})`, tStatus || undefined);
          }
          try {
            token = String(JSON.parse(tBody).data?.token || '');
          } catch {
            token = '';
          }
          if (!token) throw new AcquisitionError('EMPTY_RESPONSE', 'SpiceJet token endpoint returned no token');
          sjTokenCache.set('token', { value: token, expires: Date.now() + 8 * 60_000 });
        }

        // --- Step 2: lowfare calendar (self-healing fingerprint ladder).
        const headers = () => spiceJetBaseHeaders(token, ref);
        let body = '';
        let status = 0;
        const lastErr: string[] = [];
        const lfPayload = spiceJetLowFareBody(fromA.code, toA.code, dep);
        for (const a of [
          { label: 'chrome-h2', imp: 'chrome', hv: undefined },
          { label: 'safari-h2', imp: 'safari17_0', hv: undefined },
          { label: 'chrome-h1', imp: 'chrome', hv: '1.1' as const },
        ]) {
          try {
            const r = await cffiFetch('https://www.spicejet.com/api/v2/search/lowfare', {
              method: 'POST',
              impersonate: a.imp,
              timeoutMs: 20_000,
              headers: headers(),
              body: lfPayload,
              ...(a.hv ? { httpVersion: a.hv } : {}),
            });
            body = r.body || '';
            status = r.status;
            if (status > 0 && status !== 429 && status < 500) break; // definitive answer
            lastErr.push(`${a.label}: HTTP ${status}`);
          } catch (e: any) {
            lastErr.push(`${a.label}: ${String(e?.message || e).slice(0, 100)}`);
            status = 0;
          }
        }
        if (status === 0) throw new AcquisitionError('SERVER_ERROR', `SpiceJet fare-calendar unreachable after 3 attempts (${lastErr.join(' | ')})`);
        if (status === 401 || status === 403) {
          // Token may have idled out server-side: drop the cache so the next
          // run re-mints it (self-healing, owner rule 21 Oct).
          sjTokenCache.delete('token');
          throw new AcquisitionError('ACCESS_CHALLENGE', `SpiceJet fare-calendar access challenge (HTTP ${status})`, status);
        }
        if (status === 429) throw new AcquisitionError('RATE_LIMITED', 'SpiceJet fare-calendar rate-limited this IP', 429);
        if (status !== 200) throw new AcquisitionError('SERVER_ERROR', `SpiceJet fare-calendar HTTP ${status}`, status);
        const fares = parseSpiceJetLowFare(body);
        if (!fares.length) throw new AcquisitionError('EMPTY_RESPONSE', `SpiceJet fare-calendar returned no fares for ${fromA.code}-${toA.code}`);

        // --- Step 3: availability metadata for the depart date (best-effort).
        let journeys: ReturnType<typeof parseSpiceJetAvailability> = [];
        try {
          const r = await cffiFetch('https://www.spicejet.com/api/v3/search/availability', {
            method: 'POST',
            impersonate: 'chrome',
            timeoutMs: 20_000,
            headers: headers(),
            body: spiceJetAvailabilityBody(fromA.code, toA.code, dep),
          });
          if (r.status === 200) journeys = parseSpiceJetAvailability(r.body || '');
        } catch {
          // metadata only — never fail the fare row for this
        }
        return spiceJetDayFareItems(fares, journeys, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
      },
    },
    {
      // Air India LIVE (24 Oct 2026): the AEM booking widget on www.airindia.com
      // fires POST api.airindia.com/airline-fares/v1/search with just a public
      // Azure APIM subscription key — a ~61-day one-way INR fare calendar
      // (base + tax per date). Discovered via Browserbase CDP capture of the
      // widget's own XHR (Delhi->Mumbai, 28 Oct 2026) and verified replayed
      // browserless from the sandbox: 28 Oct ONE-WAY total 7205 (base 5410 +
      // tax 1795) — tripInfo.duration MUST be null; duration 1/4 returns
      // round-trip totals (28 Oct 14024/14150).
      // The IBE per-flight chain (prime/auth/token -> prime/search/air-bounds,
      // shapes captured in parsers/airIndiaFares.ts) is Akamai 403 from
      // datacenter IPs; the fare calendar is not, so it is the production
      // source. Ladder chrome-h2 -> safari-h2 -> chrome-h1 (self-healing).
      sourceId: 'w_flights_airindia',
      name: 'Flights worker: Air India fare calendar (airline API)',
      priority: 14,
      maxPerMinute: 4,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        let body = '';
        let status = 0;
        const lastErr: string[] = [];
        const payload = airIndiaFaresBody(fromA.code, toA.code, dep);
        for (const a of [
          { label: 'chrome-h2', imp: 'chrome', hv: undefined },
          { label: 'safari-h2', imp: 'safari17_0', hv: undefined },
          { label: 'chrome-h1', imp: 'chrome', hv: '1.1' as const },
        ]) {
          try {
            const r = await cffiFetch(AI_FARES_URL, {
              method: 'POST',
              impersonate: a.imp,
              timeoutMs: 22_000,
              headers: airIndiaFaresHeaders(),
              body: payload,
              ...(a.hv ? { httpVersion: a.hv } : {}),
            });
            body = r.body || '';
            status = r.status;
            if (status > 0 && status !== 429 && status < 500) break; // definitive answer
            lastErr.push(`${a.label}: HTTP ${status}`);
          } catch (e: any) {
            lastErr.push(`${a.label}: ${String(e?.message || e).slice(0, 100)}`);
            status = 0;
          }
        }
        if (status === 0) throw new AcquisitionError('SERVER_ERROR', `Air India fare-calendar unreachable after 3 attempts (${lastErr.join(' | ')})`);
        if (status === 401 || status === 403) {
          throw new AcquisitionError('ACCESS_CHALLENGE', `Air India fare-calendar access challenge (HTTP ${status})`, status);
        }
        if (status === 429) throw new AcquisitionError('RATE_LIMITED', 'Air India fare-calendar rate-limited this IP', 429);
        if (status !== 200) throw new AcquisitionError('SERVER_ERROR', `Air India fare-calendar HTTP ${status}`, status);
        const fares = parseAirIndiaFares(body);
        if (!fares.length) throw new AcquisitionError('EMPTY_RESPONSE', `Air India fare-calendar returned no fares for ${fromA.code}-${toA.code}`);
        // Schedule-enrichment (24 Oct discovery, best-effort by design): Air
        // India's PUBLIC flight-schedule API (flight-information/v1 — the
        // /book/flight-schedule.html component's own backend) publishes full
        // per-flight numbers/times for ANY route+date browserless with a short
        // JWT + sha256 x-signature. Any failure here just falls back to the
        // plain date-level fare row — the fare is never lost, times are never
        // invented. Only enrich when the fare calendar has an EXACT fare for
        // the requested date.
        const today0 = new Date().toISOString().slice(0, 10);
        const exactFare = [...fares].filter((f) => f.dt >= today0).find((f) => f.dt === dep);
        if (exactFare) {
          try {
            const qs = airIndiaSchedQuery(fromA.code, toA.code, dep);
            for (const imp of ['chrome', 'safari17_0']) {
              try {
                // step 1: mint the short-lived access token (response header)
                const t = await cffiFetch(AI_SCHED_TOKEN_URL, {
                  method: 'POST',
                  impersonate: imp,
                  timeoutMs: 12_000,
                  headers: airIndiaSchedHeaders(),
                  body: '',
                  returnHeaders: true,
                });
                const jwt = String((t as any).headers?.['x-access-token'] || (t as any).headers?.['X-Access-Token'] || '');
                if (t.status !== 200 || !jwt) break; // definitive: schedule flow unavailable -> fare row
                // step 2: signed schedules fetch
                const r2 = await cffiFetch(`${AI_SCHED_URL}?${qs}`, {
                  impersonate: imp,
                  timeoutMs: 15_000,
                  headers: {
                    ...airIndiaSchedHeaders(),
                    'x-access-token': `Bearer ${jwt}`,
                    'x-signature': airIndiaSchedSignature(jwt, qs),
                  },
                });
                if (r2.status === 200) {
                  const flights = parseAirIndiaSchedules(r2.body || '{}', dep);
                  if (flights.length) {
                    return airIndiaScheduledFareItems(flights, exactFare, ctx.source, rt.from, rt.to, fromA.code, toA.code);
                  }
                  break; // healthy answer, nothing published for this date
                }
              } catch {
                // next rung
              }
            }
          } catch {
            // schedule enrichment is best-effort; fall through to the fare row
          }
        }
        return airIndiaDayFareItems(fares, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
      },
    },
    {
      // Alliance Air LIVE (24 Oct 2026): bookme.allianceair.in is a plain Yii
      // PHP booking engine with NO WAF — the whole flow replays browserless.
      // Recipe (captured via Browserbase CDP filling the widget): GET / for
      // session cookies, then POST /search-schedule with the exact form body
      // (dep_date MUST be DD/MM/YYYY; any other format silently re-renders the
      // homepage; pax literally "1 pax(s)"). The rendered page embeds
      // this.dataSchedule = ["","",{full week schedule JSON}"] with per-flight
      // rows: flight_number, aircraft, availability, dep/arr times, baggage,
      // and fare_info.total_search_fare.amount INR incl. taxes.
      // Verified sandbox 24 Oct: DEL-BOM 27 Oct 9I841 ATR-72 15:25->18:30
      // INR 7147 (Basic 5500 + taxes), 6 seats left.
      sourceId: 'w_flights_allianceair',
      name: 'Flights worker: Alliance Air direct booking engine',
      priority: 14,
      maxPerMinute: 4,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        let page = '';
        let status = 0;
        const lastErr: string[] = [];
        const body = allianceAirSearchBody(fromA.code, toA.code, dep);
        for (const a of [
          { label: 'chrome-h2', imp: 'chrome', hv: undefined },
          { label: 'safari-h2', imp: 'safari17_0', hv: undefined },
          { label: 'chrome-h1', imp: 'chrome', hv: '1.1' as const },
        ]) {
          try {
            // 1. session cookies from the homepage
            const g = await cffiFetch(AA_HOME, {
              impersonate: a.imp,
              timeoutMs: 15_000,
              headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' },
              returnCookies: true,
            });
            if (g.status !== 200) { lastErr.push(`${a.label}: home HTTP ${g.status}`); continue; }
            const cookies = (g as any).cookies || {};
            // 2. form POST — exact browser body, DD/MM/YYYY dep_date
            const r = await cffiFetch(`${AA_HOME}search-schedule`, {
              method: 'POST',
              impersonate: a.imp,
              timeoutMs: 22_000,
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                'Content-Type': 'application/x-www-form-urlencoded',
                Referer: AA_HOME,
                Origin: 'https://bookme.allianceair.in',
                'Accept-Language': 'en-US,en;q=0.9',
              },
              body,
              cookies,
            });
            page = r.body || '';
            status = r.status;
            if (status > 0 && status !== 429 && status < 500) break;
            lastErr.push(`${a.label}: HTTP ${status}`);
          } catch (e: any) {
            lastErr.push(`${a.label}: ${String(e?.message || e).slice(0, 100)}`);
            status = 0;
          }
        }
        if (status === 0) throw new AcquisitionError('SERVER_ERROR', `Alliance Air unreachable after 3 attempts (${lastErr.join(' | ')})`);
        if (status === 401 || status === 403) throw new AcquisitionError('ACCESS_CHALLENGE', `Alliance Air access challenge (HTTP ${status})`, status);
        if (status === 429) throw new AcquisitionError('RATE_LIMITED', 'Alliance Air rate-limited this IP', 429);
        if (status !== 200) throw new AcquisitionError('SERVER_ERROR', `Alliance Air HTTP ${status}`, status);
        const schedule = extractAaDataSchedule(page);
        if (!schedule) throw new AcquisitionError('EMPTY_RESPONSE', 'Alliance Air search page returned no embedded schedule (wrong dep_date format or route not served)');
        const flights = parseAllianceAirSchedule(schedule, dep);
        if (!flights.length) return []; // honest empty: route/date not served that week
        return allianceAirFlightItems(flights, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
      },
    },
    {
      // Fly91 LIVE (24 Oct 2026): IBS iTravel IBE (Dojo/Spring WebFlow) behind
      // AWS ALB — NO WAF, fully browserless with curl_cffi. Recipe captured via
      // Browserbase CDP from the Drupal homepage widget (custom.js #searchBtn):
      // GET /reservation/ibe/booking?mode=searchResultInter&... (WebFlow shell,
      // form action carries fresh jsessionid+execution key) then re-POST the form
      // with _eventId=showWtLblResult -> server-rendered results page with
      // per-flight divs (number, times, board/off points, duration, fare INR)
      // and a 7-day fare strip. Nearby-airport flights (e.g. SDW when GOX
      // searched) keep their true board point, clearly labelled.
      // Verified sandbox 24 Oct: GOX-HYD 28 Oct IC 5303 12:10->13:45 4,001 INR.
      sourceId: 'w_flights_fly91',
      name: 'Flights worker: Fly91 direct booking engine',
      priority: 14,
      maxPerMinute: 4,
      timeoutMs: 32_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        // Fly91 flies from Mopa (GOX), not Dabolim (GOI); carrier-specific code fixes
        const F91_FIX: Record<string, string> = { goa: 'GOX', 'navi mumbai': 'NMB', 'navi-mumbai': 'NMB' };
        const fromCode = F91_FIX[rt.from.toLowerCase()] || fromA.code;
        const toCode = F91_FIX[rt.to.toLowerCase()] || toA.code;
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const bookingUrl = fly91BookingUrl(fromCode, toCode, dep);
        let html = '';
        let status = 0;
        const lastErr: string[] = [];
        for (const a of [
          { label: 'chrome-h2', imp: 'chrome' as const, hv: undefined },
          { label: 'safari-h2', imp: 'safari17_0' as const, hv: undefined },
          { label: 'chrome-h1', imp: 'chrome' as const, hv: '1.1' as const },
        ]) {
          try {
            const g = await cffiFetch(bookingUrl, {
              impersonate: a.imp,
              timeoutMs: 18_000,
              headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36', Referer: 'https://fly91.in/', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' },
              returnCookies: true,
            });
            if (g.status !== 200) { lastErr.push(`${a.label}: shell HTTP ${g.status}`); continue; }
            const cookies = (g as any).cookies || {};
            const action = fly91FormAction(g.body || '');
            const postUrl = action ? 'https://fly91.in' + action : bookingUrl;
            const r = await cffiFetch(postUrl, {
              method: 'POST',
              impersonate: a.imp,
              timeoutMs: 25_000,
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                'Content-Type': 'application/x-www-form-urlencoded',
                Referer: bookingUrl,
                Origin: 'https://fly91.in',
              },
              body: fly91EventBody(fromCode, toCode, dep),
              cookies,
            });
            html = r.body || '';
            status = r.status;
            if (status > 0 && status !== 429 && status < 500) break;
            lastErr.push(`${a.label}: results HTTP ${status}`);
          } catch (e: any) {
            lastErr.push(`${a.label}: ${String(e?.message || e).slice(0, 100)}`);
            status = 0;
          }
        }
        if (status === 0) throw new AcquisitionError('SERVER_ERROR', `Fly91 unreachable after 3 attempts (${lastErr.join(' | ')})`);
        if (status === 401 || status === 403) throw new AcquisitionError('ACCESS_CHALLENGE', `Fly91 access challenge (HTTP ${status})`, status);
        if (status === 429) throw new AcquisitionError('RATE_LIMITED', 'Fly91 rate-limited this IP', 429);
        if (status !== 200) throw new AcquisitionError('SERVER_ERROR', `Fly91 HTTP ${status}`, status);
        const flights = parseFly91Results(html, dep);
        if (!flights.length) return []; // honest empty: route/date not served
        return fly91FlightItems(flights, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
      },
    },
    {
      // SriLankan Airlines LIVE (24 Oct 2026): Amadeus pl-next IBE
      // (book.srilankan.com/plnext/srilankanairDX, git 26.1.40). Full chain
      // captured via Browserbase CDP: homepage GET (idxxui token) -> POST
      // /en_uk/home/srilakan-override (widget params) -> override page
      // (server-generated ENC hex) -> POST Override.action?SITE=CBGVCNEW&
      // EMBEDDED_TRANSACTION=FlexPricerAvailability&ENCT=1&ENC=<hex> ->
      // availability page embeds the complete flex-pricer JSON
      // (proposedBounds flights + recommendationList fares INR).
      // Both hosts are Imperva-gated from datacenter IPs (sandbox GET = 212B
      // Incapsula stub, book.* = "Pardon Our Interruption"), so this is a
      // SELF-DETECTING FULL-FLOW PROBE (MMT pattern): every search replays
      // the chain honestly; ACCESS_CHALLENGE while gated, full per-flight
      // data the moment a clean production IP (Hostinger) runs it.
      // Verified via CDP 24 Oct: UL122 (UL 122) MAA 09:50 -> CMB 11:10,
      // 32B, non-stop; cheapest rec 9,495 INR (base 3,705 + tax 5,790,
      // family EINSAS4, 1 seat left).
      sourceId: 'w_flights_srilankan',
      name: 'Flights worker: SriLankan Airlines direct Amadeus booking engine',
      priority: 14,
      maxPerMinute: 3,
      timeoutMs: 40_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const fromLabel = `${rt.from} (${fromA.code})`;
        const toLabel = `${rt.to} (${toA.code})`;
        const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
        const H = { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' };
        // 1. homepage: session + idxxui
        const home = await cffiFetch(SL_HOME, { impersonate: 'chrome', timeoutMs: 18_000, headers: H, returnCookies: true });
        const homeBody = home.body || '';
        if (slIsImpervaStub(homeBody)) throw new AcquisitionError('ACCESS_CHALLENGE', 'SriLankan homepage Imperva-gated from this IP (probe self-activates on a clean production IP)', 403);
        if (home.status !== 200) throw new AcquisitionError('SERVER_ERROR', `SriLankan homepage HTTP ${home.status}`, home.status);
        const idxxui = slIdxxui(homeBody);
        const cookies = (home as any).cookies || {};
        // 2. override POST -> override page (with server-generated ENC)
        const ov = await cffiFetch(SL_OVERRIDE_POST, {
          impersonate: 'chrome', timeoutMs: 20_000, method: 'POST',
          body: slOverrideBody(fromA.code, toA.code, fromLabel, toLabel, dep, idxxui),
          headers: { ...H, 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://www.srilankan.com', Referer: SL_HOME },
          cookies,
        });
        if (ov.status !== 200 || slIsImpervaStub(ov.body || '')) throw new AcquisitionError('ACCESS_CHALLENGE', 'SriLankan override page gated (Imperva)', 403);
        const enc = slEncFromOverridePage(ov.body || '');
        if (!enc) throw new AcquisitionError('ACCESS_CHALLENGE', 'SriLankan override page carried no ENC token (chain shape changed or gated)', 403);
        // 3. IBE Override.action -> availability page with embedded flex-pricer JSON
        const ibe = await cffiFetch(SL_IBE_OVERRIDE, {
          impersonate: 'chrome', timeoutMs: 25_000, method: 'POST',
          body: `SITE=${SL_IBE_SITE}&LANGUAGE=GB&EMBEDDED_TRANSACTION=FlexPricerAvailability&ENCT=1&ENC=${enc}`,
          headers: { ...H, 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://www.srilankan.com', Referer: 'https://www.srilankan.com/' },
        });
        if (slIsImpervaStub(ibe.body || '')) throw new AcquisitionError('ACCESS_CHALLENGE', 'SriLankan IBE Imperva-gated ("Pardon Our Interruption")', 403);
        if (ibe.status !== 200) throw new AcquisitionError('SERVER_ERROR', `SriLankan IBE HTTP ${ibe.status}`, ibe.status);
        const parsed = parseSriLankanAvailability(ibe.body || '', dep);
        if (!parsed) return []; // honest empty: route/date not served
        return sriLankanFlightItems(parsed.flights, parsed.cheapestFare, parsed.fareFamily, parsed.tax, parsed.base, parsed.seats, ctx.source, rt.from, rt.to, dep);
      },
    },
    {
      // Star Air LIVE (24 Oct 2026): Crane Aero IBE (hitit-ui) at
      // book-sdg.crane.aero - fully OPEN, no gating, no tokens, cold-session
      // browserless GET. Captured via Browserbase CDP: homepage form POST
      // redirects to GET /ibe/availability?depPort&arrPort&departureDate=
      // DD.MM.YYYY which is SERVER-RENDERED with full flight cards
      // (js-journey data-attrs: dep/arr epoch ms, stops, duration; flight-no
      // S5-164; per-cabin price-blocks INR). starair.in/home/LoadDestination
      // validates routes (BOM->AMD,GOX,KLH,MDA...). Verified live 24 Oct:
      // S5-164 BOM 10:35 -> KLH 11:40 from INR 4,563 (business 7,000);
      // BOM-AMD S5-705+S5-629 (1 stop, 5h35m) from INR 7,199. Star Air is a
      // regional carrier: many routes have no daily service - the availability
      // GET honestly returns a no-flights page, which parses to 0 rows.
      sourceId: 'w_flights_starair',
      name: 'Flights worker: Star Air direct (Crane Aero booking engine)',
      priority: 14,
      maxPerMinute: 4,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const H = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: STAR_HOME,
        };
        const r = await cffiFetch(starAvailUrl(fromA.code, toA.code, dep), { impersonate: 'chrome', timeoutMs: 25_000, headers: H });
        if (r.status !== 200) throw new AcquisitionError('SERVER_ERROR', `Star Air availability HTTP ${r.status}`, r.status);
        const journeys = parseStarAirAvailability(r.body || '', dep);
        if (!journeys.length) return []; // honest empty: no service that day
        return starAirFlightItems(journeys, ctx.source, rt.from, rt.to, dep);
      },
    },
    {
      // Singapore Airlines (24 Oct 2026): everything on singaporeair.com is
      // Akamai-gated from datacenter IPs; classic booking flow
      // (flightsearch/externalFlightSearch.form) needs reCAPTCHA; the homepage
      // React widget refuses SEARCH under automation. The open surface is the
      // AI Mode Flight Finder backend: POST /ai-mode/api/chat
      // {id,message:{id,role:"user",parts:[{type:"text",text}]}} returns an
      // SSE stream whose inline tool outputs carry STRUCTURED fare JSON:
      // getFareCache data.results[].data[].fares[] = {departureDate, fare,
      // redirectionUrl (ready booking deeplink with checkSum)} plus
      // validateAirports route checks. Verified LIVE 24 Oct via in-page
      // replay with cold random uuids: DEL->SIN 28 Oct economy INR 27,256;
      // BOM->SIN 30 Oct INR 43,427. Fares are SIA's fare cache ("recent
      // searches up to 4 days old") - disclosed in data_note; date-level
      // rows (no flight numbers/times from this surface).
      // SELF-DETECTING FULL-FLOW PROBE (MMT pattern): Akamai 403 expected
      // from datacenter IPs -> ACCESS_CHALLENGE presence with backoff;
      // full fare rows the moment a clean production IP runs it.
      sourceId: 'w_flights_sia',
      name: 'Flights worker: Singapore Airlines direct (AI Flight Finder fare cache)',
      priority: 15,
      maxPerMinute: 2,
      timeoutMs: 45_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const dateHuman = new Date(dep + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
        const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
        const H = { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' };
        // 1. bootstrap session on the chat page (Akamai clearance cookies)
        const boot = await cffiFetch(SIA_CHAT_PAGE, { impersonate: 'chrome', timeoutMs: 18_000, headers: H, returnCookies: true });
        if (siaIsGated(boot.status, boot.body || '')) throw new AcquisitionError('ACCESS_CHALLENGE', 'Singapore Airlines Akamai-gated from this IP (probe self-activates on a clean production IP)', boot.status);
        const cookies = (boot as any).cookies || {};
        // 2. fare-cache chat call (fresh uuid session each time)
        const uuid = () => (typeof (globalThis.crypto as any)?.randomUUID === 'function' ? (globalThis.crypto as any).randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c: string) => { const r2 = Math.random() * 16 | 0; const v = c === 'x' ? r2 : (r2 & 0x3 | 0x8); return v.toString(16); }));
        const chat = await cffiFetch(SIA_CHAT_API, {
          impersonate: 'chrome', timeoutMs: 40_000, method: 'POST',
          body: siaChatBody(siaChatPrompt(fromA.code, toA.code, dep, dateHuman), uuid),
          headers: { ...H, 'Content-Type': 'application/json', Origin: 'https://www.singaporeair.com', Referer: SIA_CHAT_PAGE, Accept: 'text/event-stream' },
          cookies,
        });
        const stream = chat.body || '';
        if (siaIsGated(chat.status, stream)) throw new AcquisitionError('ACCESS_CHALLENGE', `SIA chat API gated (HTTP ${chat.status})`, chat.status);
        if (chat.status !== 200) throw new AcquisitionError('SERVER_ERROR', `SIA chat API HTTP ${chat.status}`, chat.status);
        if (siaRouteInvalid(stream)) return []; // honest empty: SIA does not fly the route
        const rows = parseSiaChatStream(stream);
        if (!rows.length) return []; // honest empty: no fare-cache entry for this date
        return siaFareItems(rows, ctx.source, rt.from, rt.to, dep);
      },
    },
    {
      // Qatar Airways (24 Oct 2026): nbx booking BFF endpoints discovered via
      // Browserbase CDP. fare-calendars is OPEN to datacenter curl_cffi
      // (sandbox-verified LIVE: DEL-DOH 27 Oct..2 Nov INR 21,795-23,784);
      // flight-offers carries a path-specific Akamai sensor rule (403 from
      // curl_cffi, passes in real browser). SELF-DETECTING LADDER: try
      // flight-offers first (3 fingerprint rungs); persistent 403 -> honest
      // fare-calendar date-level rows. The moment the sensor rule lifts for
      // the production IP, rows upgrade to full flight-level data
      // (in-browser verified: QR579 DEL 03:45->DOH 05:35 A350-900
      // ECONOMY_CLASSIC INR 43,215; QR4781/QR4771 INR 23,244).
      // Headers from CDP: nbx_fs_api_key + qr-lang + session-id +
      // X-AssignedDeviceID are all the endpoints need.
      sourceId: 'w_flights_qatar',
      name: 'Flights worker: Qatar Airways direct booking engine (nbx BFF)',
      priority: 15,
      maxPerMinute: 2,
      timeoutMs: 45_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
        const sid = String((globalThis.crypto as any).randomUUID());
        const referer = `https://www.qatarairways.com/app/booking/flight-selection?fromStation=${fromA.code}&toStation=${toA.code}&departing=${dep}`;
        const H = { 'User-Agent': UA, ...qrHeaders(sid, referer) };
        // 1. flight-offers (full data) with 3-rung fingerprint ladder
        const rungs: { imp: 'chrome' | 'safari' | 'chrome-h1'; label: string }[] = [
          { imp: 'chrome', label: 'chrome' },
          { imp: 'safari', label: 'safari' },
          { imp: 'chrome-h1', label: 'chrome-h1' },
        ];
        let offersBlocked = false;
        for (const rung of rungs) {
          try {
            const r = await cffiFetch(QR_FLIGHT_OFFERS, {
              impersonate: rung.imp, timeoutMs: 30_000, method: 'POST',
              body: qrFlightOffersBody(fromA.code, toA.code, dep), headers: H,
            });
            if (r.status === 403) { offersBlocked = true; await new Promise(rr => setTimeout(rr, 1500)); continue; }
            if (r.status === 200) {
              const offers = parseQrFlightOffers(r.body || '', dep);
              if (offers.length) return qrFlightItems(offers, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
              offersBlocked = false; // reachable but no economy rows: fall through to calendar
            }
            break;
          } catch { offersBlocked = true; continue; }
        }
        // 2. fare-calendars fallback (open endpoint, sandbox-verified)
        const cal = await cffiFetch(QR_FARE_CALENDARS, {
          impersonate: 'chrome', timeoutMs: 30_000, method: 'POST',
          body: qrFareCalendarsBody(fromA.code, toA.code, dep), headers: H,
        });
        if (cal.status === 403) throw new AcquisitionError('ACCESS_CHALLENGE', `Qatar Airways fare-calendar gated (HTTP ${cal.status})`, cal.status);
        if (cal.status !== 200) throw new AcquisitionError('SERVER_ERROR', `Qatar fare-calendar HTTP ${cal.status}`, cal.status);
        const { requested } = parseQrFareCalendars(cal.body || '', dep);
        if (!requested) return []; // honest empty: no fare-cache entry for this route/date
        return qrCalendarItems(requested, ctx.source, rt.from, rt.to, fromA.code, toA.code);
      },
    },
    {
      // Emirates (24 Oct 2026): Cloudflare/Reblaze sensor-gated from datacenter
      // IPs, but the SRP is fully SERVER-RENDERED: one GET with a base64
      // searchRequest param returns complete flight cards in HTML (verified
      // LIVE in-browser: DEL-DXB 28 Oct EK517 16:15->18:35 INR 22,130; EK511
      // 10:35->13:00 INR 22,130; EK515 21:30->23:59 INR 22,130; EK513
      // 04:10->06:35 INR 32,410; no client-side offers XHR exists - SSR only).
      // SELF-DETECTING (owner standing rule): challenge page marker
      // sec-if-cpt-container -> honest ACCESS_CHALLENGE; auto-activates on a
      // clean production IP. 3-rung fingerprint ladder.
      sourceId: 'w_flights_emirates',
      name: 'Flights worker: Emirates direct booking site (SSR search-results)',
      priority: 15,
      maxPerMinute: 2,
      timeoutMs: 45_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
        const url = ekSearchRequestUrl(fromA.code, toA.code, dep);
        const rungs: { imp: 'chrome' | 'safari' | 'chrome-h1'; label: string }[] = [
          { imp: 'chrome', label: 'chrome' },
          { imp: 'safari', label: 'safari' },
          { imp: 'chrome-h1', label: 'chrome-h1' },
        ];
        let lastStatus = 0;
        for (const rung of rungs) {
          try {
            const r = await cffiFetch(url, {
              impersonate: rung.imp, timeoutMs: 35_000, method: 'GET',
              headers: {
                'User-Agent': UA,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9',
                Referer: 'https://www.emirates.com/in/english/',
              },
            });
            lastStatus = r.status;
            const body = r.body || '';
            if (body.includes(EK_GATE_MARKER) || /Just a moment|cf-browser|challenge-platform/i.test(body.slice(0, 4000))) {
              await new Promise(rr => setTimeout(rr, 1500));
              continue; // next rung
            }
            if (r.status === 200) {
              const flights = parseEmiratesSrp(body, dep);
              if (flights.length) return ekFlightItems(flights, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
              return []; // reachable but no cards for this route/date: honest empty
            }
            if (r.status === 403 || r.status === 429) { await new Promise(rr => setTimeout(rr, 1500)); continue; }
            break;
          } catch { continue; }
        }
        throw new AcquisitionError('ACCESS_CHALLENGE', `Emirates sensor-gated from this IP (HTTP ${lastStatus || 403}; probe self-activates on a clean production IP)`, lastStatus || 403);
      },
    },
    {
      // Cathay Pacific (24 Oct 2026): the homepage widget GET form
      // (/wdsibe/IBEFacade, no gate) hands off to the NEW "TSP" booking engine
      // (book.cathaypacific.com, Akamai) which pulls offers from plain GETs
      // on api.cathaypacific.com/tsp-svc/v1.0/: create-session -> offer-flights
      // (type=OW) -> air-calendar. Verified LIVE in-browser BOM-HKG 29 Oct:
      // 46 itineraries, CX660 02:00->09:55 77W 5h25m economy INR 33,746
      // (checked 23kg + cabin 7kg, 3 seats left). Akamai rules differ per
      // endpoint: sandbox sees offer-flights pass Akamai but 500 "No session
      // found"; create-session/air-calendar 403. SELF-DETECTING (owner
      // standing rule): 3-rung ladder; session/403 gate => honest
      // ACCESS_CHALLENGE; auto-activates on a clean production IP.
      sourceId: 'w_flights_cathay',
      name: 'Flights worker: Cathay Pacific TSP booking engine (tsp-svc API)',
      priority: 15,
      maxPerMinute: 2,
      timeoutMs: 45_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
        const apiHeaders = {
          'User-Agent': UA,
          'Accept': 'application/json, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9',
          'Origin': 'https://book.cathaypacific.com',
          'Referer': 'https://book.cathaypacific.com/',
          'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156", "Google Chrome";v="156"',
          'sec-ch-ua-mobile': '?0',
          'sec-ch-ua-platform': '"Windows"',
        };
        const params = cxParams(fromA.code, toA.code, dep);
        const rungs: { imp: 'chrome' | 'safari'; label: string }[] = [
          { imp: 'chrome', label: 'chrome' },
          { imp: 'safari', label: 'safari' },
        ];
        let lastStatus = 0;
        for (const rung of rungs) {
          try {
            // 1. prime the TSP session
            const ses = await cffiFetch(`${CX_TSP_API}create-session?${params}`, { impersonate: rung.imp, timeoutMs: 30_000, headers: apiHeaders });
            lastStatus = ses.status;
            if (ses.status === 403) { await new Promise(rr => setTimeout(rr, 1200)); continue; }
            if (ses.status !== 200) break;
            // 2. offers
            const off = await cffiFetch(`${CX_TSP_API}offer-flights?type=OW&${params}`, { impersonate: rung.imp, timeoutMs: 40_000, headers: apiHeaders });
            if (off.status === 200) {
              const flights = parseCathayOfferFlights(off.body || '');
              if (flights.length) {
                // 3. fare strip (best-effort)
                let strip;
                try {
                  const cal = await cffiFetch(`${CX_TSP_API}air-calendar?${params}`, { impersonate: rung.imp, timeoutMs: 25_000, headers: apiHeaders });
                  strip = cal.status === 200 ? parseCathayAirCalendar(cal.body || '') : undefined;
                } catch { /* strip is optional */ }
                return cxFlightItems(flights, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep, strip);
              }
              return []; // reachable but no rows for this route/date: honest empty
            }
            if (off.status === 403 || off.status === 429) { await new Promise(rr => setTimeout(rr, 1200)); continue; }
            break;
          } catch { continue; }
        }
        throw new AcquisitionError('ACCESS_CHALLENGE', `Cathay Pacific TSP API gated from this IP (HTTP ${lastStatus || 403}; probe self-activates on a clean production IP)`, lastStatus || 403);
      },
    },
    {
      // British Airways (24 Oct 2026): recipe-only availability probe. All
      // GETs on ba.com are open from datacenter IPs (incl. the
      // lookup/jsonp/cabinHelper route validator), but EVERY POST tarpits -
      // /api/grant and badotcomadapter-paa flightavailability/search hang
      // with 0 bytes on chrome+safari rungs, and even a live Browserbase
      // Chrome could not complete the availability call (Akamai BMP). Recipe
      // fully captured from the public ba-sell bundle + live CDP observation:
      // public grant -> availability POST with ondSearches body + the
      // deobfuscated baIntegrityTokenV1 (base64(hex(sha256(date+org+dst)))).
      // SELF-DETECTING (owner standing rule): 3-rung ladder, tarpit/403 =>
      // honest ACCESS_CHALLENGE; probe self-activates on a clean production
      // IP; parser is defensive and fails loudly (SCHEMA_MISMATCH) so the
      // first successful prod run gives us the exact payload to tighten.
      sourceId: 'w_flights_britishairways',
      name: 'Flights worker: British Airways booking engine (badotcomadapter-paa probe)',
      priority: 15,
      maxPerMinute: 2,
      timeoutMs: 50_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
        // 0. cheap liveness + route validation via the OPEN cabinHelper
        try {
          const ch = await cffiFetch(BA_CABIN_HELPER(fromA.code, toA.code), { impersonate: 'chrome', timeoutMs: 15_000, headers: { 'User-Agent': UA, Accept: '*/*', Referer: 'https://www.britishairways.com/travel/book/public/en_gb/' } });
          const cabins = parseBaCabinHelper(ch.body || '');
          if (ch.status === 200 && Object.keys(cabins).length === 0) return []; // route not served: honest empty
        } catch { /* cabinHelper optional; availability is the real probe */ }
        const rungs: { imp: 'chrome' | 'safari'; label: string }[] = [
          { imp: 'chrome', label: 'chrome' },
          { imp: 'safari', label: 'safari' },
        ];
        let lastStatus = 0;
        for (const rung of rungs) {
          try {
            // 1. public OAuth grant (createPublicToken from the bundle)
            const g = await cffiFetch(BA_GRANT_API, {
              impersonate: rung.imp, timeoutMs: 20_000, method: 'POST',
              headers: {
                'User-Agent': UA,
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                Authorization: 'Client client_id="bacomngprod"',
                Origin: 'https://www.britishairways.com',
                Referer: 'https://www.britishairways.com/travel/flexible-search/public/en_gb/',
              },
              body: 'grant_type=urn:com:baplc:oauth:grant:public',
            });
            lastStatus = g.status;
            if (g.status !== 200) { await new Promise(rr => setTimeout(rr, 1500)); continue; }
            const cookies = (g as any).cookies || {};
            // 2. availability POST (exact SPA recipe)
            const r = await cffiFetch(baAvailabilityUrl(fromA.code, toA.code, dep), {
              impersonate: rung.imp, timeoutMs: 30_000, method: 'POST', cookies,
              headers: {
                'User-Agent': UA,
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'Accept-Language': 'en-GB,en;q=0.9',
                'ba_integrity_tokenV1': baIntegrityToken(dep, fromA.code, toA.code),
                Origin: 'https://www.britishairways.com',
                Referer: baDeeplink(fromA.code, toA.code, dep),
              },
              body: JSON.stringify(baAvailabilityBody(fromA.code, toA.code, dep)),
            });
            if (r.status === 200 && (r.body || '').length > 200) {
              const flights = parseBaAvailability(r.body || '');
              return baFlightItems(flights, ctx.source, rt.from, rt.to, fromA.code, toA.code, dep);
            }
            if (r.status === 403 || r.status === 429) { await new Promise(rr => setTimeout(rr, 1500)); continue; }
            break;
          } catch { continue; } // tarpit/timeout -> next rung
        }
        throw new AcquisitionError('ACCESS_CHALLENGE', `British Airways availability API tarpits/gates from this IP (last HTTP ${lastStatus || 0}; probe self-activates on a clean production IP)`, lastStatus || 403);
      },
    },
    {
      // Goibibo LIVE, TWO surfaces (owner 23 Nov: "goibibo flights add kro").
      //
      // (a) FARE CALENDAR (new 23 Nov 2026): flights-cb.goibibo.com/api/fareCalendar is open browserless
      //     and publishes the per-date LOWEST INR fare with the cheapest airline named (verified live
      //     from the sandbox: IDR-DEL 28 Nov 2026 -> Rs 7,337 Air India Express, 327 date keys). Until
      //     this, Goibibo was the only flight seller in the answer with NO price at all.
      // (b) SEO ROUTE PAGE (17 Oct 2026): server-rendered per-flight schedule (airline, flight number,
      //     times) out of __NEXT_DATA__, but DATE-BLIND - it always serves one far-future service date.
      //     Kept for the schedule row, and for the honest no-fare presence card on a date it lacks.
      //
      // Neither surface may make Goibibo vanish: a priced calendar row is a complete answer on its own,
      // and a blocked route page then only costs the schedule rows.
      sourceId: 'w_flights_goibibo',
      name: 'Flights worker: Goibibo dated fares (fare-calendar API) + SSR route-page schedule',
      priority: 9,
      maxPerMinute: 4,
      timeoutMs: 35_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const depRaw = String(ctx.query?.travelDates?.depart || '');
        const wantedDate = /^\d{4}-\d{2}-\d{2}$/.test(depRaw)
          ? depRaw
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const depCompact = wantedDate.replace(/-/g, '');
        const slug = (c: string) => String(c).toLowerCase().trim().replace(/\s*\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, '-');
        const datedUrl = `https://www.goibibo.com/flights/${slug(rt.from)}-to-${slug(rt.to)}-flights/?depdate=${depCompact}`;
        const out: any[] = [];
        const problems: string[] = [];

        // ---- (a) the REAL dated fare, from Goibibo's own fare calendar ----
        try {
          const fc = await cffiFetch(goibiboFareCalendarUrl(fromA.code, toA.code, depCompact), {
            impersonate: 'chrome', timeoutMs: 20_000,
            headers: goibiboCalendarHeaders(fromA.code, toA.code, depCompact),
          });
          if (fc.status === 200) {
            out.push(...goibiboDayFareItems(parseGoibiboFareCalendar(fc.body || ''), ctx.source, rt.from, rt.to, fromA.code, toA.code, wantedDate));
          } else {
            problems.push(`fare-calendar HTTP ${fc.status}`);
          }
        } catch (e: any) {
          problems.push(`fare-calendar ${String(e?.message || e).slice(0, 90)}`);
        }

        // The calendar row is a complete, priced answer. When it prices the EXACT requested date there is
        // nothing left to prove, so the slow SSR ladder is skipped: the catalogue warmer stays fast and the
        // schedule rows are only fetched when the calendar could not price this date.
        // OWNER 24 Nov ("abhi v goibibo ka ek hi results dikh raha hai ... like flight time, flight number,
        // destination, date seats left ye sb batao"): this early return was the reason Goibibo showed ONE card.
        // The fare-calendar answers with a single route-level price (no flight number, no clock time, no seats), and
        // the moment it priced the requested date the per-flight schedule below was skipped entirely - so Goibibo
        // could never look like the other sellers. The calendar row stays, and the schedule is still read on a
        // tighter budget so the extra cards cost ~2 s, not the full 18 s ladder.
        const calendarAnswered = out.some((i: any) => i.attributes?.price_basis === 'live_fare');
        if (calendarAnswered) {
          out.sort((a: any, b: any) => (Number(a.price) || Infinity) - (Number(b.price) || Infinity));
        }

        // ---- (b) the SSR route page: per-flight schedule (date-blind, so its rows rarely survive) ----
        const url = goibiboRouteUrl(rt.from, rt.to);
        const giHeaders = {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: 'https://www.google.com/',
        };
        // Self-healing retry ladder (owner rule 21 Oct): the Akamai edge in front of goibibo.com
        // intermittently resets HTTP/2 streams (prod curl error 92, "stream 3 reset") or tarpits the
        // first hit. Ladder: chrome/h2 -> chrome/HTTP1.1 -> safari.
        let r: any;
        const lastErr: string[] = [];
        // The schedule page is a BONUS row: the fare-calendar call above is the answer, and it lands in ~0.4 s.
        // The ladder therefore runs on a tight budget (3 rungs x 6 s worst case) so Goibibo can be attempted
        // inline in a user's search - the flights sweep ceiling is 28 s and one partner may not eat it.
        // When the calendar already answered, one rung is enough: it only has to add the per-flight detail the
        // calendar cannot carry. Without a price yet, the full ladder still runs.
        const attempts: Array<{ label: string; opts: any }> = calendarAnswered
          ? [{ label: 'chrome-h2', opts: { impersonate: 'chrome', timeoutMs: 4_500, headers: giHeaders } }]
          : [
              { label: 'chrome-h2', opts: { impersonate: 'chrome', timeoutMs: 6_000, headers: giHeaders } },
              { label: 'chrome-h1', opts: { impersonate: 'chrome', timeoutMs: 6_000, headers: giHeaders, httpVersion: '1.1' as const } },
              { label: 'safari-h2', opts: { impersonate: 'safari17_0', timeoutMs: 6_000, headers: giHeaders } },
            ];
        for (const a of attempts) {
          try {
            r = await cffiFetch(url, a.opts);
            if (r.status < 500) break; // definitive answer (200/403/404/429)
            lastErr.push(`${a.label}: HTTP ${r.status}`);
            r = undefined;
          } catch (e: any) {
            lastErr.push(`${a.label}: ${String(e?.message || e).slice(0, 120)}`);
            r = undefined;
          }
        }
        if (r && r.status === 200) {
          // OWNER 24 Nov ("Goibibo ka pura schedule dikhaun (saari flights: time, stops, airline) par price na likhun,
          // sirf Check live fare"): the route page now publishes schedules only (fareDetails.rtFareMap is empty), so
          // its rows are read by the schedule parser and merged as unpriced "Check live fare" cards. They never claim a
          // price and always print the date Goibibo really publishes.
          const scheduleItems = parseGoibiboSchedule(r.body, ctx.source, url, rt.from, rt.to);
          const items = parseGoibiboSsr(r.body, ctx.source, url, rt.from, rt.to);
          if (scheduleItems.length) {
            // Cap the schedule cards so a partner can never bury the priced offers: at most 12, priced rows stay first.
            const cap = 12;
            const picked = scheduleItems
              .sort((a: any, b: any) => String(a.attributes?.departure || '').localeCompare(String(b.attributes?.departure || '')))
              .slice(0, cap);
            const have = new Set(out.map((i: any) => String(i.attributes?.flight_number || '')).filter(Boolean));
            for (const si of picked) {
              const fn = String((si as any).attributes?.flight_number || '');
              if (fn && have.has(fn)) continue;
              out.push(si);
            }
          }
          if (items.length) {
            const dated = items.filter((i: any) => String(i.travel?.date || '') === wantedDate);
            if (dated.length) {
              dated.sort((a: any, b: any) => (Number(a.price) || Infinity) - (Number(b.price) || Infinity));
              out.push(...dated.slice(0, 40));
            } else if (!out.length) {
              // No priced row and no schedule for the requested date: still show Goibibo, with the real
              // schedule of the date it DOES publish and NO price for the requested date (never another
              // day's fare dressed up as this one). The button opens Goibibo's own dated search.
              const bAttr: any = (items[0] as any)?.attributes || {};
              out.push(newRawItem(ctx.source, {
                title: `Goibibo ${bAttr.airline || 'flight'} ${bAttr.flight_number || ''} ${rt.from} → ${rt.to} on ${wantedDate} — check live fare`.replace(/\s+/g, ' ').slice(0, 200),
                brand: String(bAttr.airline || 'Goibibo'),
                seller: 'Goibibo',
                sellerUrl: datedUrl,
                travel: { route: `${String(rt.from).toLowerCase()} to ${String(rt.to).toLowerCase()}`, date: wantedDate },
                attributes: {
                  airline: String(bAttr.airline || ''),
                  flight_number: String(bAttr.flight_number || ''),
                  ...(bAttr.departure ? { departure: String(bAttr.departure) } : {}),
                  ...(bAttr.arrival ? { arrival: String(bAttr.arrival) } : {}),
                  ...(bAttr.duration ? { duration: String(bAttr.duration) } : {}),
                  stops: String(bAttr.stops ?? ''),
                  origin: String(bAttr.origin || ''),
                  destination: String(bAttr.destination || ''),
                  price_basis: 'live_fares_unavailable',
                  seller_presence: 'true',
                  booking_cta: 'Check Goibibo for this date',
                  data_note: `Goibibo's server-rendered route page only carries a far-future service date, so no fare is shown for ${wantedDate} rather than another day's price. The airline and schedule are real; the button opens Goibibo's own search for this date.`,
                  image: String(bAttr.image_url || ''),
                },
                identifiers: { sku: `gi-${slug(rt.from)}-${slug(rt.to)}-${wantedDate}` },
                evidence: {
                  sourceUrl: datedUrl,
                  extractedFields: ['route page schedule (airline, flight number, times); no fare for the requested date'],
                },
              }));
            }
          }
        } else if (r && r.status === 404) {
          problems.push('route page 404 (no such route page)');
        } else if (r) {
          problems.push(`route page HTTP ${r.status}`);
        } else {
          problems.push(`route page unreachable (${lastErr.join(' | ')})`);
        }

        if (!out.length) {
          // Only now is Goibibo honestly unavailable - and the message says which surface said what.
          throw new AcquisitionError('SERVER_ERROR', `Goibibo returned nothing: ${problems.join(' | ') || 'no rows'}`, r?.status);
        }
        // Cheapest first; a priced calendar row leads when it is the cheapest thing Goibibo has.
        out.sort((a: any, b: any) => (Number(a.price) || Infinity) - (Number(b.price) || Infinity));
        return out.slice(0, 40);
      },
    },
    {
      // Yatra FULL PER-FLIGHT (17 Oct 2026): the air-service JSON API behind the
      // Angular SRP is OPEN browserless (no cookie/sensor handshake; verified
      // from datacenter IPs). Flow: GET /air-service/dom2/trigger (mints the
      // searchId AND returns the first result batch), then per-airline polls
      // /air-service/dom2/poll?polling_id=<searchId>_<supplier> for 5 suppliers.
      // Fallback: the 60-day lowest-fare calendar. Discovered via live-browser
      // network capture; replayed and verified with curl_cffi only.
      sourceId: 'w_flights_yatra',
      name: 'Flights worker: Yatra live per-flight search (air-service API)',
      priority: 8,
      maxPerMinute: 3,
      // Worker ceiling must stay UNDER the sweep ceiling (flights 28s), otherwise every task is cut and
      // the seller silently disappears from the answer. MEASURED 3 Nov: unbounded it needs 135s.
      timeoutMs: 20_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const from = fromA.code; const to = toA.code;
        if (!from || !to) return [];
        // The dom2 service is the domestic pipeline; non-IN routes are honestly skipped.
        if (!IATA[rt.from.toLowerCase().trim()] || !IATA[rt.to.toLowerCase().trim()]) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const routeKey = `${from}${to}${dep.replace(/-/g, '')}`;
        const srp = yatraSrpUrl(from, to, dep);
        const hdrs = {
          Accept: 'application/json, text/plain, */*',
          Referer: 'https://flight.yatra.com/air-search-ui/dom2/trigger',
          'X-Requested-With': 'XMLHttpRequest',
        };

        // 1) trigger = search init + first batch.
        // Self-healing retry ladder (owner 21 Oct rule, same pattern as Goibibo):
        // the Yatra edge intermittently resets HTTP/2 streams (prod curl 92,
        // "stream 1 reset") or tarpits a first hit. Ladder: chrome/h2 ->
        // chrome/HTTP1.1 (40s for tarpits) -> safari/h2, so a transient reset
        // never drops Yatra fares from a search. A definitive HTTP answer on
        // any rung stops the ladder; only transport failures escalate.
        // INTERNAL DEADLINE (3 Nov): the acquisition ladder and the supplier polls used to be bounded only
        // by per-call timeouts, so a tarpit burned 135s and the sweep cut Yatra before it could answer.
        const yatraDeadline = Date.now() + Number(process.env.T1S_YATRA_BUDGET_MS || 15_000);
        const yatraLeft = () => yatraDeadline - Date.now();
        const yatraAttempts: Array<{ label: string; opts: any }> = [
          { label: 'chrome-h2', opts: { impersonate: 'chrome', timeoutMs: 8_000, headers: hdrs } },
          { label: 'chrome-h1', opts: { impersonate: 'chrome', timeoutMs: 6_000, headers: hdrs, httpVersion: '1.1' as const } },
          { label: 'safari-h2', opts: { impersonate: 'safari17_0', timeoutMs: 5_000, headers: hdrs } },
        ];
        let t0: any;
        const yatraErrs: string[] = [];
        for (const a of yatraAttempts) {
          if (yatraLeft() < 1_500) { yatraErrs.push(`${a.label}: skipped (budget spent)`); continue; }
          try {
            t0 = await cffiFetch(yatraTriggerUrl(from, to, dep), { ...a.opts, timeoutMs: Math.min(a.opts.timeoutMs, Math.max(1_500, yatraLeft())) });
            yatraErrs.push('');
            break; // any definitive HTTP answer (200/403/429/5xx) is classified below
          } catch (e: any) {
            yatraErrs.push(`${a.label}: ${String(e?.message || e).slice(0, 110)}`);
            t0 = undefined;
          }
        }
        if (!t0) {
          throw new AcquisitionError('SERVER_ERROR',
            `Yatra air-service unreachable on all ladder rungs (${yatraErrs.filter(Boolean).join(' | ') || 'transport errors'}); edge reset/tarpit.`, undefined);
        }
        if (t0.status === 403 || t0.status === 429) {
          throw new AcquisitionError(t0.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED', `Yatra air-service edge-blocked (HTTP ${t0.status}).`, t0.status);
        }
        if (t0.status >= 500) throw new AcquisitionError('SERVER_ERROR', `Yatra air-service HTTP ${t0.status}`, t0.status);
        if (t0.status !== 200) throw new AcquisitionError('SERVER_ERROR', `Yatra air-service HTTP ${t0.status}: ${(t0.body || '').slice(0, 120)}`, t0.status);

        // MEASURED 3 Nov 16:4x: Yatra's trigger now answers HTTP 200 with a 174KB HTML page (consent /
        // challenge shell) and no date token at all, so parseYatraBatch returned 0 rows and the worker
        // "succeeded" with nothing - a silent miss. Classify it as a challenge so sourcesFailed names it
        // and the gateHeal registry can adopt a working hop for the next sweep.
        const yatraLooksHtml = /^\s*</.test(String(t0.body || '').slice(0, 8));
        if (yatraLooksHtml) {
          throw new AcquisitionError('ACCESS_CHALLENGE',
            `Yatra air-service answered HTML instead of JSON (${String(t0.body || '').length}B) - edge challenge`, t0.status);
        }
        let items = parseYatraBatch(t0.body, ctx.source, srp, routeKey, rt.from, rt.to);
        // 2) per-airline polls (each returns one more batch)
        const sidMatch = t0.body.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        const sid = sidMatch ? sidMatch[0] : '';
        if (sid) {
          for (const sup of YATRA_SUPPLIERS) {
            if (yatraLeft() < 1_500) break; // keep the batches already acquired, never overrun the sweep
            try {
              const r = await cffiFetch(
                `https://flight.yatra.com/air-service/dom2/poll?polling_id=${sid}_${sup}&_i=${Date.now()}`,
                { impersonate: 'chrome', timeoutMs: Math.min(4_000, Math.max(1_500, yatraLeft())), headers: hdrs },
              );
              if (r.status === 200) {
                items = items.concat(parseYatraBatch(r.body, ctx.source, srp, routeKey, rt.from, rt.to));
              }
            } catch { /* soft-fail: keep batches already acquired */ }
          }
        }
        // dedupe by sku and cap
        const bySku = new Map<string, any>();
        for (const it of items) bySku.set(String(it.identifiers?.sku || it.title), it);
        const deduped = [...bySku.values()].sort((a: any, b: any) => (Number(a.price) || Infinity) - (Number(b.price) || Infinity));
        if (deduped.length) return deduped.slice(0, 40);

        // 3) calendar fallback (route with no live batch right now)
        try {
          if (yatraLeft() < 1_500) return [];
          const to2 = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10);
          const c = await cffiFetch(yatraCalendarUrl(from, to, dep.slice(0, 10), to2), { impersonate: 'chrome', timeoutMs: Math.min(5_000, Math.max(1_500, yatraLeft())), headers: hdrs });
          if (c.status === 200) {
            const cal = yatraCalendarItems(c.body, ctx.source, rt.from, rt.to, from, to, dep);
            if (cal.length) return cal.slice(0, 10);
          }
        } catch { /* fall through */ }

        // An empty 200 for a route Yatra doesn't fly is a successful "no service
        // here" answer — return [] (circuit-safe), never fabricate.
        return [];
      },
    },
    {
      // Cleartrip LIVE (17 Oct): GET /flight/search/v2 (desktop search API) returns
      // the full fare matrix browserless — headers lifted from Cleartrip's own
      // Next.js bundle (x-client-id cleartrip, channel desktop, caller UI,
      // x-unified-header with uuid trackingId). 194 cards DEL-BOM with real INR
      // totals, base+tax split, times, stops, live coupon text. Old "client-side
      // only" verdict superseded.
      sourceId: 'w_flights_cleartrip',
      name: 'Flights worker: Cleartrip live fares (search v2 API)',
      priority: 8,
      maxPerMinute: 4,
      timeoutMs: 20_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        if (!fromA.code || !toA.code) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
        const dmy = dep.split('-').reverse().join('/');
        const url = cleartripSearchUrl(fromA.code, toA.code, dmy);
        let r;
        try {
          // 12s, not 30s: the fare API either answers in ~1-3s or the Akamai edge refuses
          // outright (403). The old 30s ceiling turned every refusal into a worker TIMEOUT
          // and stole the acquisition budget from sources that do deliver (owner 2 Nov:
          // "cleartrip phle aata tha" - it is the same API, the edge now refuses our egress).
          r = await cffiFetch(url, { impersonate: 'chrome', timeoutMs: 12_000, headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'x-client-id': 'cleartrip',
            'x-source-type': 'Desktop',
            channel: 'desktop',
            'app-agent': 'DESKTOP',
            caller: 'UI',
            'x-unified-header': JSON.stringify({ platform: 'desktop', trackingId: crypto.randomUUID?.() || String(Date.now()), source: 'CLEARTRIP' }),
            Referer: 'https://www.cleartrip.com/flights',
          } });
        } catch (e: any) {
          throw new AcquisitionError('SERVER_ERROR', `Cleartrip search API unreachable: ${String(e?.message || e)}`);
        }
        if (r.status === 403 || r.status === 429) {
          throw new AcquisitionError(r.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED', `Cleartrip edge-blocked search v2 (HTTP ${r.status}).`, r.status);
        }
        if (r.status !== 200) throw new AcquisitionError('SERVER_ERROR', `Cleartrip search v2 HTTP ${r.status}`, r.status);
        const items = parseCleartripFlights(r.body, ctx.source, rt.from, rt.to, dep);
        if (!items.length) return [];
        items.sort((a: any, b: any) => (Number(a.price) || Infinity) - (Number(b.price) || Infinity));
        return items.slice(0, 40);
      },
    },
    {
      // IndiGo 6E official mobile flight-search API, reverse-engineered from the
      // Android app's Hermes bundle (browserless; static app user_key, no login):
      // POST api-prod-mobile-skyplus6e.goindigo.in/flightsearch/v1/flight/search.
      sourceId: 'w_flights_indigo',
      name: 'Flights worker: IndiGo 6E live fares (official app API)',
      priority: 6,
      maxPerMinute: 2,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const from = (await resolveAirport(rt.from, rt.fromCode)).code;
        const to = (await resolveAirport(rt.to, rt.toCode)).code;
        if (!from || !to) return []; // unknown city — honest skip (API needs IATA codes)
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const beginDate = dep.replace(/-/g, ''); // YYYYMMDD
        const body = JSON.stringify({
          criteria: [{
            dates: { beginDate, endDate: beginDate },
            flightFilters: { type: 'All' },
            stations: { originStationCodes: [from], destinationStationCodes: [to] },
          }],
          tripType: 'ONE_WAY',
          currencyCode: 'INR',
          paxInfo: { travelPurpose: '', adultCount: 1, childrenCount: 0, infantCount: 0, seniorCitizenCount: 0, extraSeat: 0 },
          specialFare: '',
          promoCode: '',
          bookingPurpose: '',
          marketType: '',
          doubleSeatSelected: false,
          tripleSeatSelected: false,
          selectedTripIndex: 0,
        });
        // Self-healing retry ladder (owner 21 Oct rule): the Akamai edge in
        // front of the mobile API is fingerprint-sensitive — chrome may be
        // 403-challenged while safari passes on a different egress, and vice
        // versa. Ladder: chrome -> safari -> chrome/HTTP1.1, stopping at the
        // first definitive answer; the web fare-calendar fallback below still
        // catches routes the calendar serves when the API stays gated.
        const indigoHeaders = {
          'user_key': '43b557c03fc85cc213e91df0f526cc7a', // static app key shipped inside the public APK
          'Content-Type': 'application/json', 'Accept': 'application/json',
        };
        const indigoAttempts: Array<{ label: string; opts: any }> = [
          { label: 'chrome-h2', opts: { impersonate: 'chrome', timeoutMs: 28_000, method: 'POST', body, headers: indigoHeaders } },
          { label: 'safari-h2', opts: { impersonate: 'safari17_0', timeoutMs: 28_000, method: 'POST', body, headers: indigoHeaders } },
          { label: 'chrome-h1', opts: { impersonate: 'chrome', timeoutMs: 28_000, method: 'POST', body, headers: indigoHeaders, httpVersion: '1.1' as const } },
        ];
        let r: any;
        const indigoErrs: string[] = [];
        for (const a of indigoAttempts) {
          try {
            r = await cffiFetch('https://api-prod-mobile-skyplus6e.goindigo.in/flightsearch/v1/flight/search', a.opts);
            break; // definitive answer from the edge (200/400/403/429/5xx)
          } catch (e: any) {
            indigoErrs.push(`${a.label}: ${String(e?.message || e).slice(0, 110)}`);
            r = undefined;
          }
        }
        if (!r) {
          throw new AcquisitionError('SERVER_ERROR', `IndiGo API unreachable on all ladder rungs (${indigoErrs.filter(Boolean).join(' | ') || 'transport errors'})`);
        }
        if (r.status === 403 || r.status === 429) {
          // Owner 2 Nov (self-healing rule): an Akamai block must repair itself. Kick a
          // background sweep that validates public proxy exits against THIS gated request and
          // stores the winners in data/proxy-pool-gated.json, which the rotator reads with a
          // wider ceiling — so the next IndiGo call rotates through an accepted hop. Fire and
          // forget: the current answer stays honest, the sweep never blocks the search.
          void import('../../common/gateHeal')
            .then((m) => m.autoHealGatedSources([{ source: 'w_flights_indigo', message: `HTTP ${r.status}` }]))
            .catch(() => undefined);
          // Try the web fare-calendar fallback before giving up.
          try {
            const dayFares = await indigoWebFareCalendar(cffiFetch, from, to, dep);
            const calItems = indigoDayFareItems(dayFares, ctx.source, rt.from, rt.to, from, to, dep);
            if (calItems.length) return calItems;
          } catch { /* fall through */ }
          throw new AcquisitionError(r.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED',
            `IndiGo mobile search API edge-blocked (Akamai ${r.status}) and web fare calendar returned no fare for this route/date.`, r.status);
        }
        if (r.status === 400 || r.status === 404 || r.status >= 500) {
          throw new AcquisitionError('SERVER_ERROR', `IndiGo API HTTP ${r.status}: ${(r.body || '').slice(0, 180)}`, r.status);
        }
        const flights = r.status === 200 ? parseIndigoSearch(r.body) : [];
        if (flights.length > 0) return indigoItems(flights, ctx.source, rt.from, rt.to, from, to, dep);
        // fallback: web fare-calendar flow (works where the mobile search API is
        // Akamai-gated) — IndiGo's own cheapest fare for the exact date
        try {
          const dayFares = await indigoWebFareCalendar(cffiFetch, from, to, dep);
          const calItems = indigoDayFareItems(dayFares, ctx.source, rt.from, rt.to, from, to, dep);
          if (calItems.length) return calItems;
        } catch { /* fall through to the honest error below */ }
        const snippet = (r.body || '').replace(/\s+/g, ' ').slice(0, 220);
        throw new AcquisitionError('EMPTY_RESPONSE', `IndiGo API no priced 6E flights for ${from}-${to} ${dep} (HTTP ${r.status}) body: ${snippet}`);
      },
    },

    {
      // Akasa Air official low-fare calendar (their own booking API, browserless):
      // GET /api/ibe/availability/v2/search returns a 61-day XML calendar of the
      // lowest Akasa fare per date for the route. Akasa is the operating airline,
      // so seller = Akasa Air and the deeplink goes to Akasa's booking flow.
      // The per-flight availability/search POST needs a generateToken call that
      // is edge-blocked (nginx 403) from datacenter IPs — calendar only.
      sourceId: 'w_flights_akasa',
      name: 'Flights worker: Akasa Air live fares (official IBE fare calendar)',
      priority: 7,
      maxPerMinute: 2,
      timeoutMs: 25_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const from = fromA.code; const to = toA.code;
        // Akasa Air is a domestic Indian carrier: routes touching a non-Indian
        // airport are honestly skipped (no such inventory exists to sell).
        if (!from || !to) return [];
        if (!IATA[rt.from.toLowerCase().trim()] || !IATA[rt.to.toLowerCase().trim()]) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        let r;
        try {
          r = await cffiFetch(akasaFareCalendarUrl(from, to, dep), {
            impersonate: 'chrome', timeoutMs: 22_000,
            headers: { Origin: 'https://www.akasaair.com', Referer: 'https://www.akasaair.com/booking' },
          });
        } catch (e: any) {
          throw new AcquisitionError('SERVER_ERROR', `Akasa Air API unreachable: ${String(e?.message || e)}`);
        }
        if (r.status === 403 || r.status === 429) {
          throw new AcquisitionError(r.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED',
            `Akasa Air fare-calendar API edge-blocked (HTTP ${r.status}).`, r.status);
        }
        // HONEST NO-SERVICE (owner 24 Oct): the fare-calendar API answers 422
        // {"code":"INVALID_STATION","message":"Invalid Origin"} for every route
        // Akasa Air does not fly (verified live: IDR-x always 422, DEL-BOM 200
        // with fares). That is a SUCCESSFUL acquisition proving "no Akasa
        // service on this route" — an honest [] that keeps the circuit closed,
        // never a SERVER_ERROR (which would damage health + inject a misleading
        // "feed unreachable" presence card for a carrier that simply does not
        // fly here).
        if (akasaHonestNoService(r.status, r.body)) {
          return [];
        }
        if (r.status === 400 || r.status >= 500) {
          throw new AcquisitionError('SERVER_ERROR', `Akasa Air API HTTP ${r.status}: ${(r.body || '').replace(/\s+/g, ' ').slice(0, 180)}`, r.status);
        }
        if (r.status !== 200) throw new AcquisitionError('SERVER_ERROR', `Akasa Air API HTTP ${r.status}`, r.status);
        const fares = parseAkasaFareCalendar(r.body);
        const items = akasaDayFareItems(fares, ctx.source, rt.from, rt.to, from, to, dep);
        // Akasa is a small network: an empty 200 calendar for a route it doesn't
        // fly is a SUCCESSFUL acquisition proving "no Akasa service here", not a
        // failure. Returning [] keeps the circuit closed so routes Akasa DOES
        // serve (e.g. DEL-BOM) are not suppressed by unrelated warm queries.
        return items;
      },
    },

    {
      // Owner OTA expansion (24 Oct). BudgetAir/Travix low-fare calendar: open
      // SOA2 GET, browserless from any IP, no session/tokens — captured from
      // the site's own datepicker XHR and replayed with curl_cffi.
      // ~348 priced dates (per-day lowest TOTAL, taxes in) for the route; the
      // full SRP is a client-side shell, so this is the fare-calendar pattern
      // (Akasa/Via/AIX). Self-healing: transient 5xx/edge blocks raise the
      // normal acquisition error and the circuit backoff handles recovery.
      // OWNER 8 Dec ("goibibo, agoda aur baki sites v add kro"): Agoda's flight bundle API was already parsed
      // (parsers/agodaFlights.ts) but no worker ever registered it, so the seller could never appear. It answers a
      // plain JSON POST with real INR bundles, so it runs inline like the other OTA workers.
      sourceId: 'w_flights_agoda',
      name: 'Flights worker: Agoda flight bundles (SearchUnbundled)',
      priority: 22,
      maxPerMinute: 4,
      timeoutMs: 18_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const from = fromA.code; const to = toA.code;
        if (!from || !to) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const res = await cffiFetch(AGODA_SEARCH_URL, {
          impersonate: 'chrome',
          method: 'POST',
          body: JSON.stringify(agodaSearchBody(from, to, dep)),
          timeoutMs: 16_000,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Origin: 'https://www.agoda.com',
            Referer: agodaFlightsSrpUrl(from, to, dep),
          },
        });
        if (res.status === 403 || res.status === 429) {
          throw new AcquisitionError(res.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED',
            `Agoda flight API edge-blocked (HTTP ${res.status}).`, res.status);
        }
        if (res.status !== 200) {
          throw new AcquisitionError('SERVER_ERROR', `Agoda flight API HTTP ${res.status}: ${(res.body || '').replace(/\s+/g, ' ').slice(0, 160)}`, res.status);
        }
        let json: unknown;
        try { json = JSON.parse(res.body); } catch {
          throw new AcquisitionError('EMPTY_RESPONSE', 'Agoda flight API returned a non-JSON body.');
        }
        const bundles = parseAgodaFlights(json);
        if (bundles.length === 0) return []; // empty 200 = honest no inventory, keeps the circuit closed
        return agodaFlightsItems(bundles, ctx.source, { from: rt.from, to: rt.to }, from, to, dep);
      },
    },
    {
      sourceId: 'w_flights_budgetair',
      name: 'Flights worker: BudgetAir/Travix low-fare calendar',
      priority: 20,
      maxPerMinute: 6,
      timeoutMs: 22_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const from = fromA.code; const to = toA.code;
        if (!from || !to) return []; // unknown city — honest skip
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const res = await cffiFetch(budgetAirCalendarUrl(from, to), {
          impersonate: 'chrome',
          timeoutMs: 20_000,
          headers: { Accept: 'application/json', Referer: 'https://www.budgetair.com/en_us/flights' },
        });
        if (res.status === 403 || res.status === 429) {
          throw new AcquisitionError(res.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED',
            `BudgetAir calendar edge-blocked (HTTP ${res.status}).`, res.status);
        }
        if (res.status !== 200) {
          throw new AcquisitionError('SERVER_ERROR', `BudgetAir calendar HTTP ${res.status}: ${(res.body || '').replace(/\s+/g, ' ').slice(0, 160)}`, res.status);
        }
        let json: unknown;
        try { json = JSON.parse(res.body); } catch {
          throw new AcquisitionError('EMPTY_RESPONSE', 'BudgetAir calendar returned a non-JSON body.');
        }
        const fares = parseBudgetAirCalendar(json);
        // An empty 200 (route with no cached Travix inventory) is an honest
        // no-service result, not an error: keeps the circuit closed.
        if (fares.length === 0) return [];
        return budgetAirDayFareItems(fares, ctx.source, rt.from, rt.to, from, to, dep);
      },
    },
    {
      // Owner OTA expansion (25 Oct). Etraveli Group — Gotogate IN storefront.
      // The brand SPA's own GraphQL SearchOnResultPage POST, captured via
      // request interception and replayed BROWSERLESS with curl_cffi: 10
      // flights/page (offset pagination), real INR fares, shareableUrl with
      // per-itinerary selectionKey as the book deeplink. No session/tokens.
      // Self-healing: 403/429 map to the normal acquisition errors so the
      // circuit backoff recovers; empty 200 = honest no-service (route closed).
      sourceId: 'w_flights_gotogate',
      name: 'Flights worker: Gotogate/Etraveli SearchOnResultPage (INR)',
      priority: 21,
      maxPerMinute: 4,
      timeoutMs: 34_000,
      run: async (ctx) => {
        return etraveliBrandSearch(ctx, GOTOGATE_IN);
      },
    },
    {
      // Owner (2 Nov): "flight mai aertrip ... add kro". Aertrip is an Indian OTA whose
      // storefront is a JS-only SPA, but its own flight API answers plain HTTP:
      //   GET /api/v1/flights/search  -> sid   (depart as DD-MM-YYYY)
      //   GET /api/v1/flights/results?sid=..&vcodes_grp=<supplier group>
      // The results feed is progressive (each supplier group answers separately), so we
      // poll the groups instead of trusting one empty answer. Aertrip SELLS the ticket,
      // so seller = Aertrip and the deeplink is Aertrip's own results page for the exact
      // route + date we searched. Verified live: IDR-DEL 19-11-2026, 6E-6627 07:15->08:45,
      // nonstop, 7284 INR all-in.
      sourceId: 'w_flights_aertrip',
      name: 'Flights worker: Aertrip own flight results API (INR)',
      priority: 12,
      maxPerMinute: 3,
      // 45 s was above the sweep ceiling, so a slow round silently lost every Aertrip row (23 Nov).
      timeoutMs: 20_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || ctx.query.entityName || '');
        const rt = routeFromQuery(raw);
        if (!rt) return [];
        const fromA = await resolveAirport(rt.from, rt.fromCode);
        const toA = await resolveAirport(rt.to, rt.toCode);
        const from = fromA.code; const to = toA.code;
        if (!from || !to) return [];
        const dep = ctx.query?.travelDates?.depart && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.travelDates.depart)
          ? ctx.query.travelDates.depart
          : new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        const today = new Date().toISOString().slice(0, 10);
        const routeLabel = `${from} to ${to}`;

        const sr = await cffiFetch(aertripSearchUrl(from, to, dep), {
          impersonate: 'chrome',
          timeoutMs: 20_000,
          headers: { Referer: aertripDeeplink(from, to, dep), Accept: 'application/json, text/plain, */*' },
        });
        if (sr.status === 403 || sr.status === 429) {
          throw new AcquisitionError(sr.status === 403 ? 'ACCESS_CHALLENGE' : 'RATE_LIMITED',
            `Aertrip search refused (HTTP ${sr.status}).`, sr.status);
        }
        if (sr.status !== 200) {
          throw new AcquisitionError('SERVER_ERROR', `Aertrip search HTTP ${sr.status}: ${(sr.body || '').replace(/\s+/g, ' ').slice(0, 160)}`, sr.status);
        }
        const sid = parseAertripSid(sr.body);
        if (!sid) return []; // honest: no search session minted, no rows claimed

        const out: any[] = [];
        const seen = new Set<string>();
        // OWNER 7 Nov ("aertrip website v ni dikha"): measured live, Aertrip's per-supplier groups fill
        // PROGRESSIVELY - group 6e answered 100 ffk rows on the first poll for 12 Nov while the other
        // groups were still empty shells, and for 19 Nov every group was empty on poll 1. Three rounds
        // were not enough to see that data, so the worker polls up to five rounds (1.2s apart, well
        // inside its 45s ceiling) and stops as soon as it has a usable set. No row is ever invented:
        // if Aertrip really has nothing priced for the date, the worker still says so honestly.
        // OWNER 23 Nov ("check aertrip why the data is not coming"): MEASURED — polling the seven supplier
        // groups ONE BY ONE took 16.7 s, so the flights sweep (28-42 s, shared across 28 sources) cut Aertrip
        // before it could answer: it was in sourcesAttempted and in NEITHER succeeded nor failed. The groups
        // are independent reads of the same session, so they now go out TOGETHER (one round ≈ one request
        // time, not seven), two rounds instead of five, and a tighter per-call ceiling.
        for (let round = 0; round < 2; round++) {
          const answers = await Promise.all(AERTRIP_GROUPS.map(async (group) => {
            try {
              const r = await cffiFetch(aertripResultsUrl(sid, group), {
                impersonate: 'chrome',
                timeoutMs: 8_000,
                headers: { Referer: aertripDeeplink(from, to, dep), Accept: 'application/json, text/plain, */*' },
              });
              return r.status === 200 ? r.body : '';
            } catch { return ''; }
          }));
          for (const body of answers) {
            if (!body) continue;
            const rows = parseAertripJourneys(body, { source: ctx.source, fromCode: from, toCode: to, dateIso: dep, routeLabel, today });
            for (const it of rows) {
              const k = String(it.identifiers?.sku || '');
              if (k && seen.has(k)) continue;
              if (k) seen.add(k);
              out.push(it);
            }
          }
          if (out.length >= 12) break; // enough for a comparison card set; stop spending requests
          if (round === 0) await new Promise((res) => setTimeout(res, 700));
        }
        if (out.length) return out;
        throw new AcquisitionError('EMPTY_RESPONSE', `Aertrip answered no priced journeys for ${from}-${to} ${dep} (sid ${sid.slice(0, 8)}…, ${AERTRIP_SELLER} groups polled).`);
      },
    },

    {
      // Owner OTA expansion (25 Oct). Etraveli Group — FlightNetwork IN
      // storefront. Same SearchOnResultPage recipe as Gotogate (identical
      // platform), independent brand host + inventory for seller diversity.
      sourceId: 'w_flights_flightnetwork',
      name: 'Flights worker: FlightNetwork/Etraveli SearchOnResultPage (INR)',
      priority: 22,
      maxPerMinute: 4,
      timeoutMs: 34_000,
      run: async (ctx) => {
        return etraveliBrandSearch(ctx, FLIGHTNETWORK_IN);
      },
    },
  ],
};
registerVerticalWorker(flightsWorker);
