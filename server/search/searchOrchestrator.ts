/**
 * SearchOrchestrator (Section 6): the end-to-end pipeline.
 *
 * USER SEARCH → query understanding → vertical detection → entity extraction →
 * L1 cache → L2 redis → L3 MySQL catalogue → eligible fresh results returned →
 * targeted incremental refresh → parallel independent acquisition → parsing →
 * normalization → entity/variant/seller matching → price/fee/currency validation →
 * availability/freshness validation → evidence → persist + price history → cache →
 * rank comparable offers → affiliate deep links.
 *
 * Honesty rules enforced here:
 *  - No enabled sources → honest "unavailable" state with a clear notice. NEVER fake results.
 *  - Cached data is labeled CACHED_VERIFIED, never LIVE_VERIFIED.
 *  - Slow sources never block verified results (progressive, bounded parallel acquisition).
 */
import type { AdapterResult, NormalizedOffer, ParsedQuery, SearchResponse, SearchStateFlags, SourceConfig } from '../types';
import { canonicalCity, knownCityInText } from '../common/cityAlias';
import { recordSourcePrices, enrichFailedWithLastPrice } from '../common/lastPrice';
import { buildCacheKey, cacheGet, cachePut, cacheDel, revalidateInBackground } from '../common/cache';
import { log } from '../common/logger';
import { devicePoolHasOptedIn } from '../egress/devicePool';
import { firstPaintMs, resultDeadlineMs } from './latencyBudget';
import { aiAssistedUnderstanding, understandQuery } from '../query/queryUnderstanding';
import { selectSources } from '../sources/registry';
import { acquireParallel } from '../sources/orchestrator';
import { routeKeyOf, dateKeyOf, saveSellerMemory, loadSellerMemory, mergeSellerMemory } from './sellerMemory';
import type { AcquisitionOutcome } from '../sources/orchestrator';
import { dedupeOffers, normalizeOffer } from '../pipeline/normalization';
import { validateOffer } from '../pipeline/validation';
import { computeEffectivePrice } from '../pipeline/pricing';
import { computeFreshness, isServable } from '../pipeline/freshness';
import { withBrandImages, withLenderLogos, withMerchantLogos, stripMerchantLogoFallbacks, withCardArt, stripCardLogoStandIns } from '../pipeline/brandImage';
import { withProductImages } from '../pipeline/productImages';
import { resolveCanonicalEntity } from '../pipeline/entityMatching';
import { rankOffers } from '../pipeline/ranking';
import { passesQueryRelevance } from './queryRelevance';
import { filterRowsForDepartment, getEcomDepartment, resolveEcomDepartment, rowHasCategoryEvidence, rowMatchesDepartment } from '../lens/ecomDepartments';
import { backfillRowImages, collapseSellerVariants, gateFeedProductRows } from './productMatchGate';
import { buildFlightSellerPresence, PRESENCE_SHOW_ON_EMPTY_IDS } from './sellerPresence';
import { getVerticalEngine } from '../verticals/verticalEngine';
import { findCatalogueOffers, persistOffer, recordPriceSnapshot, type CatalogueRow } from '../catalogue/catalogueService';
import { recallGood } from './lastKnownGood';
import { enrichFlightSchedules } from '../common/flightSchedule';
import { enforceAccountKind, requestedAccountKind } from './accountTypeGate';
import { enforceRequestedTravelDate, normalizeTravelDate, offerTravelDate, enforceRequestedCity, dropUnpricedRows, reconcileVerifiedSources } from './travelDateGate';
import { backfillFlightTimes, hideFlightRowsWithoutTimes, noteFlightTimeDrop } from './flightTimeBackfill';
import { gateRapidoRows } from './rapidoPriceGate';
import { cityFromRouteText } from '../workers/parsers/osmTravel';
import { canonCity } from '../workers/parsers/rapidoCabs';
import { filterByNamedProviders } from '../verticals/verticalEngine';
import { attachAffiliateDeepLinks } from '../affiliate/affiliateNetwork';
import { createMaskingPointer, resolveMaskingPointer } from '../affiliate/deeplink';
import { merchantDeepLink, withDeliveryArea } from '../affiliate/merchantLinks';
import { pollKey, forgetPending } from '../api/pollBudget';
import { dropExcludedOffers } from '../registry/verticalExclusions';
import { normalizeHotelRows } from './hotelPriceNormalize';

export interface SearchInput {
  query: string;
  vertical?: string;
  pincode?: string;
  city?: string;
  locality?: string;
  lat?: number;
  lng?: number;
  /** Explicit travel dates from the frontend (YYYY-MM-DD); override defaults when present. */
  travelDates?: { depart?: string; return?: string };
  guests?: number;
  /**
   * Per-request ceiling on the COLD first-paint wait (owner 27 Oct, "1 second ke andar
   * results chahiye"). The product page passes ~900ms: it answers with whatever real rows
   * exist by then and keeps the rest arriving via pendingRefresh polling. Other verticals
   * keep the 3.2s default so their slow sources still make the first paint.
   */
  coldDeadlineMs?: number;
  /** Explicit pickup/drop labels (cab, owner 25 Oct): the app's granular picker
   * knows the exact Photon label + city; regex route extraction from rawQuery
   * loses the city for bare locality names ("Rajwada" -> Nashik). */
  from?: string;
  to?: string;
}

function parseCatalogueAttributes(raw: unknown): Record<string, string> {
  if (!raw) return {};
  if (typeof raw === 'string') { try { const p = JSON.parse(raw); return p && typeof p === 'object' ? p : {}; } catch { return {}; } }
  return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
}

function rowToOffer(row: CatalogueRow, isLiveNow: boolean): NormalizedOffer {
  // Catalogue rows are re-validated for freshness; a stored LIVE_VERIFIED label is
  // downgraded to CACHED_VERIFIED when served from storage (Section 9 rule).
  const status = row.freshness_status === 'LIVE_VERIFIED' ? 'CACHED_VERIFIED' : (row.freshness_status as any);
  return {
    id: `cat_${row.id}`,
    canonicalEntityId: row.canonical_entity_id ?? null,
    canonicalVariantId: null,
    vertical: row.vertical as any,
    title: row.title,
    identifiers: {},
    // Catalogue rows persist their full attribute set (image_url, rating, city, gallery...).
    // Hydrate it — dropping it left every replayed hotel/flight row image-less, which
    // surfaced as the recurring "photo not published by source" placeholder bug.
    attributes: parseCatalogueAttributes(row.attributes),
    vendor: row.vendor,
    seller: row.seller,
    sellerUrl: row.seller_url || undefined,
    brand: row.brand || undefined,
    // The offers table has no travel column; parsers persist route/date as
    // attributes. Hydrate o.travel from them so flight group keys (flight no +
    // date + dep time) survive the catalogue path (owner 22 Oct grouping bug).
    travel: (() => {
      const a: any = parseCatalogueAttributes(row.attributes);
      return a?.route || a?.travel_date ? { route: a.route, date: a.travel_date } : undefined;
    })(),
    location: { pincode: row.location_pincode || undefined, city: row.location_city || undefined },
    prices: {
      listPrice: row.mandatory_total ?? undefined,
      mandatoryTotal: row.mandatory_total ?? undefined,
      effectivePrice: row.effective_price ?? undefined,
      currency: row.currency,
      fees: {},
    },
    availability: (row.availability as any) || 'unknown',
    matchState: 'MATCHED',
    freshnessStatus: isServable(status as any) ? status as any : 'STALE',
    validationStatus: (row.validation_status as any) || 'PARTIAL',
    confidence: Number(row.confidence) || 0.5,
    provenance: {
      sourceId: row.source_id,
      sourceMethod: 'cached_catalogue',
      adapterVersion: '-',
      parserVersion: '-',
      fetchedAt: row.fetched_at,
    },
  };
}

/**
 * Cache policy (Section 8, tuned for instant page loads):
 *   Travel (flights/hotels/bus/cab/movies) — fares move: 5 min fresh, 15 min stale-serve.
 *   Everything else (ecommerce/grocery/food/…) — 15 min fresh, 45 min stale-serve.
 * Stale responses are served IMMEDIATELY (milliseconds) while a background refresh
 * re-acquires live prices. Fresh results are only ever as old as the TTL above.
 */
function searchCacheTtl(vertical: string): { ttlSec: number; staleSec: number } {
  // Owner 29 Oct ("movies, ecommerce, credit card ye sb har samay change ni hote — din me ek
  // baar peeche se chale aur data real time sab ko mile"): a film's showtimes, a phone's
  // listed price and a bank's card table move at most once a day. They now share the finance
  // policy — 24h fresh / 48h stale-while-revalidate — so every user reads the saved
  // catalogue instantly and the ONE daily live refresh happens in the keep-warm rotation
  // (DAILY_CATALOGUE_SEEDS) instead of on each request.
  // Owner 29 Oct (corrected same day: "sorry din mai ek baar ni hr 1 ghunte mai ek baar kro.
  // hr city ke liye check kr naa"): ONE HOUR, not one day, and per city. These catalogues
  // move hourly enough (new showtimes, price drops, fresh card offers) that a day-old row is
  // misleading, while a per-request scan is what made them feel slow. 1h fresh + 3h
  // stale-while-revalidate: the keep-warm rotation (every 12 min) re-scrapes each city's set
  // as it expires and every user reads the saved catalogue instantly.
  if (['movies', 'ecommerce', 'creditcards'].includes(vertical)) return { ttlSec: 3_600, staleSec: 10_800 };
  if (['flights', 'hotels', 'bus', 'cab'].includes(vertical)) return { ttlSec: 300, staleSec: 900 };
  // Owner 23 Oct ("loan, insurance, credit card, bank account ka data change ni
  // hota frequently — save kr ke result fast do, din me ek baar scrap krwao"):
  // these finance segments publish rate/card/account tables that move at most
  // daily, and the freshness engine already credits them 24h fresh
  // (VERTICAL_DEFAULT_TTL 86400). The generic 15-min search TTL was forcing a
  // full live re-scrape every 15 minutes for data that had not changed — the
  // segment felt slow because each expiry meant a 5-20s pipeline. Now: 24h
  // fresh + 48h stale-serve (stale-while-revalidate refreshes in the background
  // on the first stale hit). User searches are instant cache hits; the keep-warm
  // rotation performs the ONE daily live scrape per query.
  if (['loans', 'insurance', 'creditcards', 'banking'].includes(vertical)) return { ttlSec: 86_400, staleSec: 172_800 };
  return { ttlSec: 900, staleSec: 2700 };
}

/**
 * Owner 24 Oct ("redbus/abhibus ka result kabhi aata hai kabhi ni aata hai —
 * permanently fix"): a BUS response whose live pipeline ATTEMPTED a primary
 * live source (AbhiBus or redBus) but carries no rows from it is a tarpit
 * window being observed, not the truth for the next 5 minutes. Cache such a
 * response for only 2 minutes (stale-serve 4) so the very next poll re-attempts
 * the missing source and the gap self-heals, instead of sitting behind the
 * normal 5/15-min bus TTL. Sources that were not even attempted (circuit) keep
 * the full window (nothing to re-attempt this cycle).
 */
const BUS_PRIMARY_LIVE_SELLERS = ['abhibus', 'redbus'];
export function busSelfHealTtl(vertical: string, response: SearchResponse, ttlSec: number, staleSec: number): { ttlSec: number; staleSec: number } {
  if (vertical !== 'bus' || !response.results?.length) return { ttlSec, staleSec };
  const attempted = (response.state?.sourcesAttempted || []) as unknown as string[];
  const sellers = (response.results as any[]).map((o) => String(o?.seller || '').toLowerCase());
  for (const seller of BUS_PRIMARY_LIVE_SELLERS) {
    const wasAttempted = attempted.some((x) => String(x).includes(seller));
    if (wasAttempted && !sellers.includes(seller)) return { ttlSec: 120, staleSec: 240 };
  }
  return { ttlSec, staleSec };
}

/**
 * Thin-result poison guard (owner 25 Oct "app pr ek hi result, website pr sb"):
 * a COMPLETED scan that verified 5+ sources but landed <=2 rows is a tarpit
 * snapshot (all live sources gated that instant, only a catalogue row
 * survived) — e.g. the 403-era e-commerce snapshot that served 1 JioMart row
 * with 11 sources "verified" and stopped the app's poll chain. Cache such a
 * response for only 2 minutes so the very next poll re-scans and the snapshot
 * self-heals, instead of serving as a fresh cache hit for the full TTL.
 * Healthy scans keep the full window.
 */
export function thinResultTtl(response: SearchResponse, ttlSec: number, staleSec: number): { ttlSec: number; staleSec: number } {
  const n = response.results?.length || 0;
  const succeeded = (response.state?.sourcesSucceeded || []).length;
  if (n <= 2 && succeeded >= 5) return { ttlSec: 120, staleSec: 240 };
  return { ttlSec, staleSec };
}

/**
 * PROGRESSIVE COLD-START (21 Oct, owner request): a cold cache must never block
 * the UI for 6-40s while live sources acquire. If the L3 catalogue holds fresh
 * (<1h) validated rows for the vertical, they are returned IMMEDIATELY as real
 * (honest) partial results and the full live pipeline continues in the
 * background (deduped per cacheKey). Clients re-post the same search a few
 * seconds later and pick up the completed live response from cache; the
 * response's state.pendingRefresh tells them a refresh is still running.
 */
const inflightPipelines = new Map<string, Promise<SearchResponse>>();
/**
 * The SAME pipelines, indexed by the plain question (vertical|query|city|pin|depart|return).
 *
 * Why this exists (owner 3 Nov, "price aana hi chaiye"): runSearch answers fast on purpose - the
 * catalogue floor goes out immediately with pendingRefresh true while the real acquisition keeps
 * running, and its promise lives only in inflightPipelines keyed by the hashed cache key. A route
 * cannot await that hash, so "wait for the whole seller set" had nothing real to wait on and the
 * previous attempt guessed by polling (which restarted acquisition and answered 0 rows in 20s).
 * This registry lets awaitSettledAnswer() await the ACTUAL run once, so one search returns the
 * settled sweep with every seller that answered.
 */
const pipelineByQuestion = new Map<string, Promise<SearchResponse>>();

/** How much of each seller the catalogue floor may carry, and the floor's overall cap. */
const FLOOR_PER_SELLER = Number(process.env.T1S_FLOOR_PER_SELLER) || 60;
const FLOOR_MAX_ROWS = Number(process.env.T1S_FLOOR_MAX_ROWS) || 480;

/**
 * Round-robin the catalogue floor by seller.
 *
 * A plain "newest N rows" read is dominated by whichever partner wrote last (measured: 40 of 40 rows from one seller),
 * so the first paint looked like a two-partner app even with fifteen sellers in the catalogue. Taking each seller's
 * newest rows in turn keeps every answering partner on the first screen, and the cap still bounds the payload.
 */
export function diversifyFloorBySeller<T extends Record<string, any>>(
  rows: T[],
  perSeller = 60,
  maxRows = 480,
): T[] {
  if (rows.length <= perSeller) return rows;
  const buckets = new Map<string, T[]>();
  for (const r of rows) {
    const key = String(r?.seller || r?.vendor || r?.source_id || 'unknown').toLowerCase().trim();
    const list = buckets.get(key);
    if (list) list.push(r); else buckets.set(key, [r]);
  }
  if (buckets.size <= 1) return rows.slice(0, maxRows);
  const out: T[] = [];
  const keys = [...buckets.keys()];
  let added = true;
  while (added && out.length < maxRows) {
    added = false;
    for (const k of keys) {
      const list = buckets.get(k)!;
      const taken = Math.min(perSeller, list.length);
      void taken;
      if (list.length) {
        out.push(list.shift()!);
        added = true;
        if (out.length >= maxRows) break;
      }
    }
  }
  return out;
}

export function questionKeyOf(input: {
  vertical?: string; query?: string; city?: string; pincode?: string;
  travelDates?: { depart?: string; return?: string };
}): string {
  return [
    String(input.vertical || ''), String(input.query || ''), String(input.city || ''),
    String(input.pincode || ''), String(input.travelDates?.depart || ''), String(input.travelDates?.return || ''),
  ].join('|').toLowerCase();
}

/**
 * Await the settled sweep for exactly this question: the fast catalogue answer first, then the
 * live pipeline's own promise if that answer was still pending. Returns whichever is better.
 */
export async function awaitSettledAnswer(
  input: SearchInput,
  budgetMs = Number(process.env.T1S_FULL_SWEEP_MS || 18_000),
): Promise<SearchResponse | null> {
  // OWNER 4 Dec ("super fast bnao"): a cold flights search measured 45.8s on production and still answered with a
  // 286-byte "still scanning" marker, because this awaited the ENTIRE sweep before saying anything. Real rows are
  // usually in hand within a couple of seconds, so the answer is now taken as soon as it carries rows; the sweep
  // keeps running for the same request and the client's next poll reads the settled, complete seller set. Nothing
  // is dropped — this only decides WHEN the first byte leaves, not what the finished answer contains.
  const startedAt = Date.now();
  const firstPass = runSearch(input).catch(() => null);
  // OWNER 8 Dec ("first paint pr hi sb answer ... super fast"): the fast window was up to 2.5 s, and when it expired
  // this function called runSearch() a SECOND time and then waited on the live pipeline for the whole sweep budget -
  // measured 12.3 s on the first call after a deploy and 3.4 s warm, for an answer the catalogue could already give.
  // The window is now 800 ms (T1S_FIRST_PAINT_MS) and an expired window answers from last-known-good - a COMPLETE
  // finished sweep for the same question, every seller that answered it - flagged pendingRefresh so the client's next
  // poll still replaces it with fresh prices. The live pipeline keeps running in the background either way.
  const FIRST_PAINT_MS = Number(process.env.T1S_FIRST_PAINT_MS) || 800;
  const early = (await Promise.race([
    firstPass,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), FIRST_PAINT_MS)),
  ])) as SearchResponse | null;
  if (early && (early as any).results?.length && !(early as any).state?.pendingRefresh) return early;
  if (!early) {
    try {
      const remembered = recallGood(input);
      if (remembered && Array.isArray(remembered.rows) && remembered.rows.length >= 4) {
        return {
          query: input,
          results: remembered.rows,
          latencyMs: Date.now() - startedAt,
          state: {
            servedFrom: 'last_verified',
            sourcesAttempted: [],
            sourcesSucceeded: [],
            sourcesFailed: [],
            pendingRefresh: true,
          },
        } as unknown as SearchResponse;
      }
    } catch { /* fall through to the honest partial */ }
    // No complete answer remembered yet (a genuinely cold question): answer with whatever the pipeline holds now.
    const partial = (await runSearch(input).catch(() => null)) as SearchResponse | null;
    if (partial) return partial;
  }
  const first = early ?? (await firstPass);
  const pending = !first || Boolean((first as any).state?.pendingRefresh);
  if (!pending) return first;
  // OWNER 8 Dec ("4 sec bhi bahut acha time hai results ke liye"): an answer with NO rows is not an answer. The
  // pipeline registry is keyed per question and a cold flight question often has no entry yet, so this used to
  // return the 286-byte still-scanning marker at ~0.27 s and the customer saw an empty screen. Now an empty first
  // pass waits for real rows, bounded by T1S_CONTENT_WAIT_MS (default 4 s) - inside the ceiling the owner accepted.
  // Answers that DO carry rows still leave immediately, exactly as before.
  if (!((first as any)?.results || []).length) {
    const contentWait = Number(process.env.T1S_CONTENT_WAIT_MS) || 4_000;
    const withRows = (await Promise.race([
      firstPass,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), contentWait)),
    ]).catch(() => null)) as SearchResponse | null;
    if (withRows && ((withRows as any).results || []).length) return withRows;
  }
  const live = pipelineByQuestion.get(questionKeyOf(input));
  if (!live) return first;
  const settled = await Promise.race([
    live.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(800, budgetMs))),
  ]);
  if (!settled) return first;
  const firstRows = ((first as any)?.results || []).length;
  const settledRows = ((settled as any)?.results || []).length;
  return settledRows >= firstRows ? settled : first;
}
/**
 * Waits for the COMPLETE answer to this question, up to `budgetMs`, and returns the best thing it holds when the
 * budget ends.
 *
 * OWNER 12 Dec ("flights ek poll mai result ni de raha, 3 poll lagta hai ... final wala sahi aana chahiye"):
 * awaitSettledAnswer() answers as soon as ANY rows exist (owner 4 Dec, "super fast"), which is right for a background
 * refresh but wrong for a user PRESS: the press got 2 price-less rows, then 130 rows from 8 sellers, then the final
 * 205 rows from 10 sellers, over three polls. A press has to show the finished set once.
 *
 * It joins the pipeline that is ALREADY running for this exact question (never a second scrape). If none is running
 * it starts the normal search and waits on that. A pipeline that outlives the budget does not lose anything: it
 * keeps filling the cache and the client's next read gets it. What is returned at the budget is the richest answer
 * seen so far, never an empty marker while rows exist.
 */
export async function awaitFinalAnswer(input: SearchInput, budgetMs = 20_000): Promise<SearchResponse | null> {
  const budget = Math.max(2_000, budgetMs);
  const deadline = Date.now() + budget;
  const first = runSearch(input).catch(() => null);
  let best = (await Promise.race([first, new Promise<null>((r) => setTimeout(() => r(null), Math.min(1_500, budget)))])) as SearchResponse | null;
  const complete = (a: SearchResponse | null) => !!a && ((a as any).results || []).length > 0 && !(a as any).state?.pendingRefresh;
  if (complete(best)) return best;
  const richer = (a: SearchResponse | null, b: SearchResponse | null) =>
    ((a as any)?.results || []).length > ((b as any)?.results || []).length ? a : b;
  while (Date.now() < deadline) {
    const live = pipelineByQuestion.get(questionKeyOf(input));
    const remaining = deadline - Date.now();
    if (live) {
      const done = (await Promise.race([live.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), remaining))])) as SearchResponse | null;
      if (done) { best = richer(done, best); if (((done as any).results || []).length) return best; }
    } else {
      // No pipeline registered (it just finished, or has not been created yet): read what the cache holds now.
      const now = (await runSearch(input).catch(() => null)) as SearchResponse | null;
      best = richer(now, best);
      if (complete(now)) return now;
      await new Promise((r) => setTimeout(r, Math.min(700, Math.max(0, deadline - Date.now()))));
    }
  }
  // The budget is spent. The sweep keeps writing to the cache after the last poll above, and measured 12 Dec a cold
  // Indore->Ahmedabad press ended at 21 s with 0 rows while the finished 217-row answer was in the cache a moment later.
  // One last read of what is held NOW, taking the richest of it and everything seen so far.
  try {
    const last = (await Promise.race([runSearch(input), new Promise<null>((r) => setTimeout(() => r(null), 1_200))])) as SearchResponse | null;
    best = richer(last, best);
  } catch { /* the last read is an improvement, never a blocker */ }
  return best ?? ((await first) as SearchResponse | null);
}
/** Newest live partial snapshot per cacheKey while a cold pipeline runs (owner 22 Oct):
 *  a re-poll must serve the sources that have ALREADY landed instead of blocking on
 *  the full pipeline. `response` memoizes the finalized partial until a newer
 *  snapshot arrives (each onPartial invalidates it). */
interface InflightPartial { snap: AcquisitionOutcome; response: SearchResponse | null }
const inflightPartials = new Map<string, InflightPartial>();

async function progressiveCatalogueResponse(
  vertical: string,
  inputQuery: ParsedQuery,
  offers: any[],
  start: number,
  pending: boolean
): Promise<SearchResponse> {
  const anyOffers = offers as any[];
  // Owner 22 Oct: the instant catalogue partial paints before live rows land —
  // gated-seller presence rows (Yatra/IndiGo/Akasa/Expedia) must appear here too,
  // not just in the finalized full response.
  // OWNER 7 Nov (screenshot: flights "delhi -> mumbai" showed IndiGo/Expedia/BudgetAir cards with
  // NO price while real fares were 3): the 3 Nov rule is absolute - NO PRICE, NO CARD. Unpriced
  // seller-presence cards are OFF by default now (env T1S_PRESENCE_CARDS=1 re-enables them for a
  // deliberate experiment); the module and its deeplinks stay, they just never count as results.
  if (String(vertical) === 'flights') {
    // The builder itself decides who may appear (owner 8 Dec: mandated sellers always, the rest only when
    // T1S_PRESENCE_CARDS=1 and fewer than three timed fares are on screen).
    const presence = await buildFlightSellerPresence(inputQuery, anyOffers);
    // The catalogue partial skips the full pipeline's image steps, so brand
    // logos are resolved here for the injected rows (cheap favicon chain).
    if (presence.length) anyOffers.push(...withBrandImages(presence));
  }
  // OWNER 3 Nov ("27 Nov search answers 3 Nov rows, on desktop web, mobile web and the app"):
  // this floor IS the first paint the client shows (servedFrom 'catalogue', pendingRefresh true),
  // and it was built straight from the catalogue with only buildLiveCtx's date check - which the
  // measured production answer bypassed (31 rows dated 2026-11-03 for a 2026-11-27 search, twice).
  // The same strict rule now runs here, so the very first card set is date-correct too.
  {
    const floorGate = enforceRequestedTravelDate(anyOffers as any[], String(vertical), {
      depart: inputQuery.travelDates?.depart,
      return: inputQuery.travelDates?.return,
      checkin: (inputQuery.travelDates as any)?.checkin,
      checkout: (inputQuery.travelDates as any)?.checkout,
    }, { strictUndated: true, undatedAsPresence: false });
    if (floorGate.dropped) {
      log.info('Search', 'catalogue floor rows dropped for answering a different travel date', {
        vertical: String(vertical),
        asked: normalizeTravelDate(inputQuery.travelDates?.depart) || '',
        dropped: floorGate.dropped,
        kept: floorGate.kept.length,
        droppedOn: floorGate.droppedOn,
      });
      anyOffers.length = 0;
      anyOffers.push(...(floorGate.kept as any[]));
    }
    // CITY GATE (owner 3 Nov 5-7 Nov question): a catalogue hotel row can name a different city
    // than the one asked for - measured: Shimla query answered 40 Manali properties with prices.
    const floorCity = enforceRequestedCity(anyOffers as any[], String(vertical), inputQuery.location?.city || inputQuery.rawQuery);
    if (floorCity.dropped) {
      log.info('Search', 'catalogue floor rows dropped for another city', {
        vertical: String(vertical), asked: String(inputQuery.location?.city || '').slice(0, 40),
        dropped: floorCity.dropped, kept: floorCity.kept.length, droppedCities: floorCity.droppedCities,
      });
      anyOffers.length = 0;
      anyOffers.push(...(floorCity.kept as any[]));
    }
  }
  for (const o of anyOffers) {
    if (o.freshnessStatus === 'LIVE_VERIFIED') o.freshnessStatus = 'CACHED_VERIFIED';
    if (o.provenance) o.provenance.replayedFromCache = true;
  }
  return {
    query: inputQuery,
    results: anyOffers,
    state: {
      servedFrom: 'catalogue',
      sourcesAttempted: [],
      sourcesSucceeded: [],
      sourcesFailed: [],
      reusedCatalogue: true,
      triggeredRefresh: true,
      pendingRefresh: pending,
    },
    latencyMs: Date.now() - start,
    totalSearchLatencyMs: Date.now() - start,
  } as SearchResponse;
}

/**
 * Catalogue cold-start rows are query-gated for product-name verticals (owner rule,
 * verified bug 22 Oct: back-to-back searches served the PREVIOUS query's rows —
 * 'washing machine' returned NIKE shoes from a 'nike shoes' search minutes earlier
 * because the catalogue lookup is vertical-wide with no query dimension). The
 * same passesQueryRelevance gate the supplementary path uses (line ~337) applies
 * here, so an instant cold-start only shows rows that match the typed query.
 * Route verticals (flights/bus/cab/hotels) are exempt: their rows are keyed by
 * route/city attributes the token gate cannot see, and they keep their own
 * strict filters.
 */
/**
 * Owner 23 Oct ('3-2-1 countdown khtm hote hi results aane chahiye'): a fully cold
 * query whose sources are all still mid-flight must NOT hang the caller until the
 * slowest source settles (ecom cold first rows took 30-40s -> the app's 30s HTTP
 * timeout killed the search and the owner saw the empty state). When the 3s
 * loader countdown ends with no live row yet and nothing honest to borrow from
 * the catalogue, return this EMPTY pendingRefresh marker instead: the app polls
 * every 2s and the PROGRESSIVE POLL branch streams partial rows in as each
 * source lands. Nothing is fabricated — zero rows is the truth at this instant.
 */
async function stillAcquiringResponse(parsed: ParsedQuery, start: number): Promise<SearchResponse> {
  return {
    query: parsed,
    results: [],
    state: {
      servedFrom: 'unavailable',
      sourcesAttempted: [],
      sourcesSucceeded: [],
      sourcesFailed: [],
      reusedCatalogue: false,
      triggeredRefresh: true,
      pendingRefresh: true,
      honestNotice: 'Live sources are still scanning for exactly what you typed — results start arriving within seconds.',
    },
    latencyMs: Date.now() - start,
    totalSearchLatencyMs: Date.now() - start,
  } as SearchResponse;
}

const RELEVANCE_GATED_CATALOGUE = new Set(['ecommerce', 'grocery', 'food', 'movies', 'movie']);

/** Owner 23 Oct (destination-matrix audit): the bus/flights cold-start floor
 * borrowed ANY recent row from the origin city — 'Indore to Shirdi' painted
 * Indore->Bhopal/Goa buses until the live pass landed. A borrowed row must now
 * carry the queried DESTINATION (and origin) in its route text; no honest
 * match -> no borrowed rows (the first live row paints instead — never a
 * wrong-route row). Non-route queries keep the previous behaviour untouched. */
export function routeFloorMatches(
  rawQuery: string | undefined,
  offer: { title?: string; subtitle?: string; travel?: { route?: string }; attributes?: Record<string, unknown> | null },
): boolean {
  const q = String(rawQuery || '').toLowerCase();
  const sides = q.split(/\s+to\s+/);
  if (sides.length < 2) return true; // not a route query -> old behaviour
  const parens = /\([^)]*\)/g;
  const tokens = (side: string) => side
    .replace(parens, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !['the', 'and'].includes(t));
  const dest = tokens(sides[sides.length - 1]);
  const origin = sides.length > 2 ? tokens(sides[1]) : tokens(sides[0]);
  if (!dest.length) return true;
  const attrs = offer.attributes || ({} as Record<string, unknown>);
  // Owner 24 Oct ("indore se mumbai bola to indore-delhi dikha raha hai"): the
  // old check searched the WHOLE title text, so a borrowed Delhi-route row
  // whose title merely MENTIONED the destination ("... via Mumbai · Indore →
  // Delhi") passed the floor and painted wrong-route itineraries on the first
  // partial of a fresh route. A borrowed row must now DECLARE a route whose
  // ENDPOINTS match: the row's origin side names a queried origin token and
  // its destination side names a queried destination token. No parseable
  // route -> cannot prove relevance -> never borrowed.
  const sideText = (t: string) => t.toLowerCase().replace(parens, ' ');
  const hits = (rowSide: string, toks: string[]) => {
    const s = sideText(rowSide);
    return toks.some((t) => new RegExp(`\\b${t}\\b`).test(s));
  };
  const matches = (declared: { originSide: string; destSide: string }) =>
    hits(declared.destSide, dest) && (!origin.length || hits(declared.originSide, origin));
  // Route-bearing attributes first, parsed independently (a travel.route field
  // never contains sentence noise); then, only when no route attribute exists,
  // the title+subtitle text.
  const routeFields = [offer.travel?.route, typeof attrs.route === 'string' ? attrs.route : '']
    .map((f) => String(f || '').trim()).filter(Boolean);
  for (const f of routeFields) {
    const d = declaredRouteSides(f);
    if (d && matches(d)) return true;
  }
  const declared = declaredRouteSides(`${offer.title || ''} ${offer.subtitle || ''}`);
  if (!declared) return false;
  return matches(declared);
}

/** Parse a row's declared route out of its route-bearing text. Separators are
 * unicode arrows, "->" or the word "to". For multi-leg itineraries
 * ("Indore → Mumbai → Delhi") the overall route is first-endpoint to
 * last-endpoint. Returns null when no route is declared. */
function declaredRouteSides(text: string): { originSide: string; destSide: string } | null {
  const re = /(?:\u2192|->|\s+to\s+)/gi;
  const seps: { idx: number; len: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    seps.push({ idx: m.index, len: m[0].length });
    if (seps.length > 8) break; // defensive: absurd text, treat as unparseable
  }
  if (seps.length === 0) return null;
  const first = seps[0];
  const last = seps[seps.length - 1];
  return { originSide: text.slice(0, first.idx), destSide: text.slice(last.idx + last.len) };
}

/**
 * CITY GATE (owner 28 Oct, second attempt). First attempt required `location_city = city` in SQL
 * and that REGRESSED the feed: the photo-rich rows from most sources carry no location_city at
 * all, so hotels/Indore dropped from 262 rows/8 sellers/247 photos to 40 photoless rows.
 * The rule is now the narrower, honest one: keep a row whose city matches or is unknown, but drop
 * a row that NAMES a different major city (that is how Goa hotels appeared under 'Indore').
 */
const MAJOR_CITIES = [
  'goa', 'mumbai', 'delhi', 'new delhi', 'bengaluru', 'bangalore', 'hyderabad', 'chennai', 'kolkata',
  'pune', 'jaipur', 'udaipur', 'jodhpur', 'agra', 'varanasi', 'lucknow', 'kanpur', 'nagpur', 'nashik',
  'ahmedabad', 'surat', 'vadodara', 'rajkot', 'indore', 'bhopal', 'gwalior', 'jabalpur', 'raipur',
  'chandigarh', 'amritsar', 'ludhiana', 'dehradun', 'shimla', 'manali', 'rishikesh', 'haridwar',
  'kochi', 'cochin', 'trivandrum', 'thiruvananthapuram', 'coimbatore', 'madurai', 'mysore', 'mysuru',
  'mangalore', 'vizag', 'visakhapatnam', 'vijayawada', 'bhubaneswar', 'patna', 'ranchi', 'guwahati',
  'srinagar', 'jammu', 'ajmer', 'pushkar', 'mount abu', 'lonavala', 'mahabaleshwar', 'nainital',
  'mussoorie', 'darjeeling', 'gangtok', 'shillong', 'pondicherry', 'puducherry', 'varkala',
  'alleppey', 'alappuzha', 'munnar', 'wayanad', 'kodaikanal', 'ooty', 'gurgaon', 'gurugram',
  'noida', 'faridabad', 'ghaziabad', 'thane', 'navi mumbai', 'secunderabad', 'vapi', 'siliguri',
];

export function namesOtherCity(text: string, city?: string): boolean {
  if (!city) return false;
  const hay = String(text || '').toLowerCase();
  const want = String(city || '').toLowerCase().trim();
  if (!hay || !want) return false;
  if (hay.includes(want)) return false; // it names the city we asked for
  return MAJOR_CITIES.some((c) => c !== want && new RegExp(`\\b${c}\\b`).test(hay));
}

/** Floor windows per vertical (owner 28 Oct): travel rows are fetched in cycles, so a bus/hotel
 *  answer older than an hour is still the honest last-verified fare. Exported for tests. */
export function floorWindows(vertical: string): { strict: number; fallback: number } {
  const travelish = vertical === 'flights' || vertical === 'hotels' || vertical === 'bus' || vertical === 'cab';
  return travelish ? { strict: 3600, fallback: 24 * 3600 } : { strict: 24 * 3600, fallback: 72 * 3600 };
}

/** Age window filter shared by the strict floor and its fallback (exported for tests). */
export function filterRowsByAge(rows: any[], maxAgeSec: number, now = Date.now()): any[] {
  return rows.filter((r) => (now - new Date(r.fetched_at).getTime()) / 1000 < maxAgeSec && r.validation_status !== 'INVALID');
}

/**
 * OWNER 28 Oct ('bus, food, movies ni de raha'): the cold-start floor only accepted rows
 * younger than ONE HOUR for travel verticals (bus/flights/cab/hotels). A bus route whose
 * sources are gated for a few hours therefore had NO floor at all — the first paint was
 * literally empty while a perfectly good last-verified fare sat in MySQL. The floor now
 * retries the same query — same route gate, same relevance gate — with a wider window
 * (24h for travel, 72h elsewhere) when the strict window cannot fill it. The rows are the
 * same rows the app already shows as "last verified"; nothing is invented, and the live
 * pipeline still replaces them seconds later.
 */
async function freshCatalogueOffers(
  vertical: string,
  input: SearchInput,
  parsed: ParsedQuery,
  maxAgeSec = 3600,
  fallbackMaxAgeSec?: number,
): Promise<any[]> {
  // Route/product terms so the floor's candidate set is ABOUT this query (see the
  // query-aware lookup in catalogueService); the vertical's own route/relevance gates below
  // still decide what is finally painted.
  const STOPWORDS = new Set(['to', 'from', 'in', 'at', 'for', 'the', 'and', 'near', 'me', 'on', 'of', 'a', 'an', 'best', 'cheap', 'cheapest', 'price', 'under', 'hotels', 'hotel', 'bus', 'buses', 'flights', 'movies', 'tickets']);
  const queryTerms = String(parsed.rawQuery || input.query || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  // Preference, never a filter: a query term narrows the candidate set to rows ABOUT this
  // search, and when the catalogue words the row differently ("DEL → BOM" for "delhi to
  // mumbai", "HP 15s" for "Laptops") the plain lookup still runs, so the floor can never be
  // emptier than it was before.
  // OWNER 8 Dec ("haan muje first paint pr hi sb answer chaiye super fast"): this floor read asked for 40 rows ordered
  // by fetched_at DESC, so the first paint was ALWAYS the newest 40 rows - i.e. whichever seller wrote last. Measured
  // BLR->COK 9 Dec: first paint 40 rows / 2 sellers while the settled answer for the same question held 342 rows /
  // 15 sellers. The window is now wide enough to hold every seller's page, and it is diversified per seller before the
  // cap, so one chatty partner can never crowd the others out of the first screen.
  let rows = await findCatalogueOffers(vertical, { pincode: input.pincode, city: queryCityOf(input), limit: 800, queryTerms });
  if (!rows.length) rows = await findCatalogueOffers(vertical, { pincode: input.pincode, city: queryCityOf(input), limit: 800 });
  rows = diversifyFloorBySeller(rows as any[], FLOOR_PER_SELLER, FLOOR_MAX_ROWS);
  const now = Date.now();
  // Drop rows that name a different major city (Goa properties under an Indore search).
  // Rows whose city is simply unknown stay: they are the ones that carry real photos.
  const cityGate = (r: any) =>
    !namesOtherCity(`${r.title || ''} ${r.subtitle || ''} ${typeof r.attributes === 'string' ? r.attributes : JSON.stringify(r.attributes || {})}`, input.city);
  const cityRows = rows.filter(cityGate);
  const usable = cityRows.length >= 4 ? cityRows : rows;
  const strict = filterRowsByAge(usable, maxAgeSec, now);
  // Only reach for older rows when the strict window is thin; the caller needs >=4 rows
  // to paint a floor at all, and a stale-but-real fare beats an empty page.
  const window = strict.length >= 4 || !fallbackMaxAgeSec ? strict : filterRowsByAge(usable, fallbackMaxAgeSec, now);
  let offers = window.map((r) => rowToOffer(r, false));
  // Department browse (owner 29 Oct): the catalogue is vertical-wide and holds every
  // category at once, so a tab tap must be judged by ITS category - the phone-family
  // token gate is both too strict (it dropped tablets/TVs promised by the tab) and too
  // loose (a "Smartphone Compatible" SSD passed it).
  const browseDept = getEcomDepartment((input as any).browseDepartmentId);
  if (browseDept) {
    // Catalogue replay is a vertical-wide dump, so a department needs POSITIVE category
    // evidence here ("HP 15s-fq5329TU" is a laptop by brand/model, "SanDisk SSD" is not a
    // phone). Live rows below are judged on the weaker blocklist instead, because they
    // were fetched by the department's own acquisition term.
    offers = (offers as any[]).filter((o) => {
      const title = String(o?.title || '');
      if (!rowMatchesDepartment(title, browseDept)) return false;
      const brand = String(o?.brand || o?.attributes?.brand || '');
      return rowHasCategoryEvidence(title, brand, browseDept);
    });
  } else if (RELEVANCE_GATED_CATALOGUE.has(vertical)) {
    offers = offers.filter((o) => passesQueryRelevance(o, parsed));
  }
  // Route-aware floor (owner 23 Oct): bus/flights borrowed rows must name the
  // queried route, or the floor is skipped for that row — never show a
  // wrong-route bus/flight during the cold-start window.
  if (vertical === 'bus' || vertical === 'flights' || vertical === 'cab') {
    // Owner 23 Oct ("rapido ni aa raha" follow-up): the cab cold-start floor
    // borrowed ANY recent intra-city row from the same city — "Bhawarkuan to
    // Rajwada" painted "Palasia to Rajwada" rows. Same strict route gate as
    // bus/flights: a borrowed cab row must name the queried origin AND
    // destination, or the floor is skipped for that row.
    offers = offers.filter((o) => routeFloorMatches(parsed.rawQuery ?? input.query, o));
  }
  // Hotel art gate (owner 28 Oct, 'results mai image ni aaya'): catalogue rows written by
  // pre-gallery batches carry no photo, so the floor painted a booking-site logo where the
  // property should be. Photo-bearing rows win the floor; photoless rows are allowed only
  // when nothing better exists (they then render the honest placeholder, never a logo).
  if (vertical === 'hotels') {
    const withPhoto = offers.filter((o: any) => {
      const u = String(o.attributes?.image_url || o.attributes?.image || '');
      return u && !/s2\/favicons|brand-logos\//.test(u);
    });
    if (withPhoto.length >= 4) offers = withPhoto;
  }
  // Bank search bar (owner 21 Oct): a query that NAMES a provider must not serve every
  // other bank's catalogue rows during the instant cold-start window. Apply the SAME
  // provider rule the live pipeline's engine filter uses.
  // Owner 22 Oct ("bahut saare vertical mai image ni aa raha"): the progressive
  // cold-start path skipped the brand-image pipeline entirely, so every instant
  // catalogue card (account/banking rows have no seller/vendor to self-serve an
  // image) rendered blank. Attach the same brand/lender favicons the live pipeline
  // uses; the live pass then upgrades them to crisp Wikidata logos where available.
  return withBrandImages(filterByNamedProviders(offers, parsed?.entityName) as any[]) as any[];
}

/**
 * Owner 23 Oct (3s-countdown sync): runSearch now returns a fast pendingRefresh
 * marker/partial on cold queries instead of waiting for the slowest source.
 * That is exactly right for the app/web feed (progressive polls top it up),
 * but SERVER-SIDE consumers that build a COMPLETE view from one call — product
 * page compare offers, scan competitor quotes, grocery basket compare, insight
 * spreads — need the settled set. This wrapper polls the same query until the
 * pipeline stops refreshing (or the bounded deadline), returning the fullest
 * response seen. Polls are cheap: they coalesce onto the inflight pipeline and
 * serve partial snapshots within 600ms.
 */
/**
 * Fast path (owner 27 Oct): "we need fast results" — 8s budget was used even when
 * rows already existed, because the poll loop kept waiting while a background
 * refresh was pending. This returns the FIRST usable snapshot:
 *   1. cached/live rows from a single runSearch pass  -> ~50ms when cache is warm
 *   2. if that pass is empty, one short extra pass (sources often need a beat)
 * It never waits on pendingRefresh: refresh continues in the background and the
 * next request is served from cache.
 */
export async function runSearchFast(input: SearchInput, coldBudgetMs = 1_500): Promise<SearchResponse> {
  const fast = await runSearchFastInner(input, coldBudgetMs);
  return gateTravelDateResponse(input, gateEcommerceResponse(input, fast));
}

/**
 * FULL-SWEEP SETTLE (owner 3 Nov: "jitne v sellers hai unn sb ka data aaye, kabhi 2 seller ka live
 * aata hai kabhi 5 seller ka, aur ye hr vertical mai ho raha hai").
 *
 * The answer used to race the pipeline with a ~2s budget, so it returned whatever had landed by
 * then - two sellers one minute, five the next. This waits for the pipeline to SETTLE (state
 * pendingRefresh false, i.e. every worker for the vertical has answered, failed or hit its own
 * ceiling) and returns that final answer, so one search carries the whole seller set. The wait is
 * bounded: if the sweep is still running at the ceiling the newest snapshot is returned unchanged
 * and keeps its honest pendingRefresh flag.
 *
 * It never starts a second acquisition - every poll joins the SAME in-flight pipeline.
 */
export async function settleSearchComplete(
  input: SearchInput,
  budgetMs = Number(process.env.T1S_FULL_SWEEP_MS || 18_000),
): Promise<SearchResponse | null> {
  const started = Date.now();
  let last: SearchResponse | null = null;
  while (Date.now() - started < Math.max(1000, budgetMs)) {
    let attempt: SearchResponse | null = null;
    try { attempt = await runSearch({ ...input, coldDeadlineMs: 1500 }); } catch { attempt = null; }
    if (attempt) {
      last = attempt;
      if (!(attempt as any).state?.pendingRefresh) return attempt;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return last;
}

/**
 * SETTLE FOR THE REQUESTED DATE (owner 3 Nov, requirement 3: "a single user search must fan out to
 * all partner workers ... and return one unified payload ... without requiring duplicate user
 * searches").
 *
 * The strict gate created a new failure mode the moment it went live: the catalogue floor is wiped
 * for a future date, so the FIRST answer of a cold search became 0 rows with pendingRefresh - which
 * is honest but forces the user to search again, exactly what the owner forbade. Measured after the
 * 3 Nov deploy: flights/hotels/bus for 2026-11-27 all answered 0 rows in 1.5-3.2s while the live
 * pipeline was still working.
 *
 * This helper keeps the gate (nothing wrong-dated can come out) but waits for the SAME in-flight
 * search to produce rows FOR THE REQUESTED DATE, polling the cheap cached path instead of starting
 * any new acquisition, so one press is enough. It returns the first answer that survives the gate,
 * or the last answer it saw once the budget is spent.
 */
export async function settleForRequestedDate(
  input: SearchInput,
  budgetMs = Number(process.env.T1S_DATE_SETTLE_MS || 9000),
): Promise<SearchResponse | null> {
  const started = Date.now();
  const gate = (r: SearchResponse | null) => {
    if (!r) return { rows: [] as any[], response: r };
    const g = enforceRequestedTravelDate((r.results || []) as any[], String(input.vertical || ''), {
      depart: input.travelDates?.depart,
      return: input.travelDates?.return,
      checkin: (input.travelDates as any)?.checkin,
      checkout: (input.travelDates as any)?.checkout,
    }, { strictUndated: true, undatedAsPresence: false });
    return { rows: g.kept as any[], response: r };
  };
  let last: SearchResponse | null = null;
  while (Date.now() - started < Math.max(600, budgetMs)) {
    let attempt: SearchResponse | null = null;
    try { attempt = await runSearch({ ...input, coldDeadlineMs: 1200 }); } catch { attempt = null; }
    const g = gate(attempt);
    if (g.rows.length) return { ...(attempt as SearchResponse), results: g.rows };
    if (attempt) last = attempt;
    await new Promise((r) => setTimeout(r, 300));
  }
  return last;
}

/**
 * FINAL travel-date gate for an ANSWER (owner 3 Nov: "search results ... intermittently returns
 * cached or misaligned results from entirely different dates ... reproducible on desktop web,
 * mobile web and the app").
 *
 * Why this had to become a wrapper and not only a pipeline step: runSearch has several return
 * paths - the warm cache replay, the progressive CATALOGUE floor, the still-acquiring marker -
 * and the floor path (servedFrom 'catalogue', pendingRefresh true) is what the client actually
 * paints first. Measured on production 3 Nov before this change: flights IDR-DEL asked for
 * 2026-11-27 answered 31 rows ALL dated 2026-11-03, and the same 31 for 2026-11-10 - the gate
 * ran in finalizeLive, which those paths never reach. Applying the identical rule here means no
 * answer can carry another day's fare whichever path produced it.
 *
 * A row whose date cannot be read is only dropped for date-answering travel verticals when the
 * request HAS a date... no: it is kept, because presence/schedule rows are honest and the gate's
 * contract is "provably wrong", never "unproven". What this wrapper adds is the purge: if the
 * gate empties an answer, the response says so (results [], pendingRefresh true) instead of
 * handing back the other day's rows.
 */
/**
 * OWNER 4 Nov (CPU): this gate walks EVERY row of an answer (date parse + city compare + price read
 * + exit re-mint) and the clients poll the SAME cached response object every ~2s while a sweep runs,
 * so an identical, already-gated answer was being re-gated dozens of times for byte-identical output.
 * The work is a pure function of (response object, requested dates/city), so the signature of the
 * last successful pass is remembered per response object (WeakMap - nothing retained after eviction).
 * Same object + same request = the answer is returned untouched; a different request or a mutation
 * that changes the object identity still runs the full gate, so no stale rule can leak.
 */
const gatePassMemo = new WeakMap<object, string>();

export function gateTravelDateResponse(input: SearchInput, response: SearchResponse): SearchResponse {
  if (!response || !Array.isArray(response.results) || response.results.length === 0) return response;
  const signature = [
    String(input.vertical || ''),
    String(input.travelDates?.depart || ''),
    String(input.travelDates?.return || ''),
    String((input.travelDates as any)?.checkin || ''),
    String((input.travelDates as any)?.checkout || ''),
    String(input.city || ''),
  ].join('|');
  if (gatePassMemo.get(response as unknown as object) === signature) return response;
  const gated = gateTravelDateResponseUncached(input, response);
  if (gated && typeof gated === 'object') gatePassMemo.set(gated as unknown as object, signature);
  return gated;
}

function gateTravelDateResponseUncached(input: SearchInput, response: SearchResponse): SearchResponse {
  if (!response || !Array.isArray(response.results) || response.results.length === 0) return response;
  const vertical = String(input.vertical || response.query?.vertical || '');
  const gate = enforceRequestedTravelDate(response.results as any[], vertical, {
    depart: input.travelDates?.depart,
    return: input.travelDates?.return,
    checkin: (input.travelDates as any)?.checkin,
    checkout: (input.travelDates as any)?.checkout,
  }, { strictUndated: true, undatedAsPresence: false });
  // Account TYPE honesty (owner 9 Nov): "demat account" must not answer savings rows. Applied before
  // the price/date gates so the tail can never be filled with a different account type.
  if (vertical === 'account' || vertical === 'banking') {
    const kind = requestedAccountKind(String(input.query || ''));
    if (kind) {
      const typed = enforceAccountKind(response.results as any[], kind);
      if (typed.dropped) {
        log.info('Search', 'rows dropped for another account type', { vertical, kind, dropped: typed.dropped, droppedKinds: typed.droppedKinds });
        response.results = typed.kept as any;
        if (!response.results.length) {
          response.state = { ...(response.state || {}), sourcesSucceeded: [], pendingRefresh: true, triggeredRefresh: true } as any;
          return response;
        }
      }
    }
  }
  // Owner 3 Nov: no price = not shown. This removes presence cards, undated hotel properties and
  // every "price on site" placeholder from the ANSWER, so what a user sees always carries a live
  // price for this search.
  const priced = dropUnpricedRows(response.results as any[], vertical);
  if (priced.dropped) {
    log.info('Search', 'price-less rows withheld from the answer', { vertical, dropped: priced.dropped, kept: priced.kept.length });
    response.results = priced.kept as any;
    if (!response.results.length) {
      response.state = { ...(response.state || {}), sourcesSucceeded: [], pendingRefresh: true, triggeredRefresh: true } as any;
      return response;
    }
  }
  const cityGate = enforceRequestedCity(response.results as any[], vertical, input.city || String(input.query || ''));
  if (cityGate.dropped) {
    log.info('Search', 'rows dropped for another city (final answer gate)', {
      vertical, dropped: cityGate.dropped, droppedCities: cityGate.droppedCities,
    });
    response.results = cityGate.kept as any;
    if (!response.results.length) {
      response.state = { ...(response.state || {}), sourcesSucceeded: [], pendingRefresh: true, triggeredRefresh: true } as any;
      return response;
    }
  }
  // EXIT DATES (owner 3 Nov, 5->7 Nov question): a catalogue hotel row carries the link it was
  // mined with, so /api/out reopened Agoda with checkIn fixed to the requested day but los=1 -
  // a 5->7 Nov search landed on a 5->6 Nov page. Re-mint the hotel exit from THIS request's
  // check-in AND check-out so the nights match what the user asked for.
  if (vertical === 'hotels' && input.travelDates?.depart) {
    const city = String(input.city || '').trim();
    response.results = (response.results as any[]).map((o: any) => {
      // OWNER 10 Dec 2026 ("indore location mai search krta hoon, partner site pr redirect ho kr mumbai mai khulta
      // hai, jb ki partner site pr indore hi aana chaiye aur deeplink ni hai bahut jagah"): the exit was re-minted
      // from `seller || vendor`, but the answer's rows carry the merchant in `provider` - so every row missed the
      // builder and kept the Google-search URL it was scraped with (or a bare partner homepage), which lands on the
      // partner's DEFAULT city (Mumbai) instead of the searched one. `provider` is now part of the lookup.
      const dest = merchantDeepLink(String(o?.seller || o?.vendor || o?.provider || o?.merchant || ''), String(o?.title || ''), 'hotels', {
        city,
        date: String(input.travelDates?.depart || ''),
        return: String(input.travelDates?.return || ''),
      });
      if (!dest) return o;
      return { ...o, sellerUrl: createMaskingPointer(dest, { offerId: String(o?.id || '') }) };
    });
  }
  // HOTEL PRICE NORMALISATION (owner 2 Dec: "same hotel ka price yatra pr bahut jyda aa raha hai"): one row per
  // (hotel, seller) - the cheapest room - ranked on the inclusive total, so a premium room or a tax-exclusive
  // headline can no longer produce a fake "62% less than other sites".
  if (vertical === 'hotels' || vertical === 'hotel') {
    try {
      const before = (response.results as any[]).length;
      const { rows: hotelRows, stats } = normalizeHotelRows(response.results as any[], String(input.city || ''));
      if (stats.deduped || stats.inclusiveAdjusted) {
        log.info('Search', 'hotel rows normalised for like-for-like comparison', {
          city: input.city, before, after: hotelRows.length, deduped: stats.deduped,
          inclusiveAdjusted: stats.inclusiveAdjusted, groups: stats.groups,
        });
      }
      response.results = hotelRows as any;
    } catch (e: any) {
      log.warn('Search', 'hotel price normalisation skipped', { error: String(e?.message || e).slice(0, 120) });
    }
  }

  // Header honesty: 'N sources verified' must equal the shops the user can actually see.
  const verified = reconcileVerifiedSources(response.results as any[], (response.state as any)?.sourcesSucceeded);
  if (verified.length !== ((response.state as any)?.sourcesSucceeded || []).length) {
    log.info('Search', 'verified-source count reconciled to the rows in the answer', {
      vertical,
      claimed: ((response.state as any)?.sourcesSucceeded || []).length,
      visible: verified.length,
      claims: verified.join(','),
    });
    response.state = { ...(response.state || {}), sourcesSucceeded: verified } as any;
  }
  if (!gate.dropped) return response;
  log.info('Search', 'rows dropped for answering a different travel date (final answer gate)', {
    vertical,
    asked: normalizeTravelDate(input.travelDates?.depart) || '',
    dropped: gate.dropped,
    kept: gate.kept.length,
    droppedOn: gate.droppedOn,
  });
  response.results = gate.kept as any;
  if (!response.results.length) {
    // Nothing honest to show for THIS date: say "still scanning" rather than replay another day.
    response.state = {
      ...(response.state || {}),
      pendingRefresh: true,
      triggeredRefresh: true,
    } as any;
  }
  return response;
}

async function runSearchFastInner(input: SearchInput, coldBudgetMs = 1_500): Promise<SearchResponse> {
  const started = Date.now();
  // One shared 3s wait no matter how many callers join: poll the SAME pipeline until real
  // rows exist. Returning an empty "still acquiring" marker here is what made the product
  // page paint 'Price unavailable' while sources were still landing rows (owner 27 Oct).
  let best: SearchResponse = await runSearch(input);
  const rows = (r: SearchResponse) => (r.results || []).length;
  if (rows(best) > 0) return best;
  const hardStop = started + Math.max(coldBudgetMs, 400);
  while (Date.now() < hardStop) {
    await new Promise((r) => setTimeout(r, 200));
    // Never let a follow-up attempt push the response PAST the caller's ceiling: each retry
    // gets only the budget that is actually left (owner 27 Oct, "1 second ke andar").
    const left = hardStop - Date.now();
    if (left < 200) break;
    let next: SearchResponse;
    try { next = await runSearch({ ...input, coldDeadlineMs: Math.max(200, left - 120) }); } catch { break; }
    if (rows(next) > rows(best)) best = next;
    if (rows(next) > 0) return next;
  }
  return best;
}

/**
 * Final product gate for an e-commerce ANSWER (owner 28 Oct). runSearch has several
 * return paths — the warm cache replay, the progressive catalogue answer, the
 * still-acquiring marker and the full pipeline — and only the last one runs the
 * assembler. Gating inside the assembler therefore missed the FAST path that most
 * users actually get ("iphone 18" answered with 148 catalogue rows including a
 * Rs.6,999 "CG MOBILE iPhone 18 Pro" knock-off and no colour collapse). This wrapper
 * applies the same identity gate to whatever the pipeline decided to return, so every
 * path answers with the same product family.
 */
function gateEcommerceResponse(
  input: SearchInput,
  response: SearchResponse,
  parsedVertical?: string,
): SearchResponse {
  if (!response || !Array.isArray(response.results) || response.results.length === 0) return response;
  const vertical = String(parsedVertical || response.query?.vertical || input.vertical || '');
  const query = String(input.query || '').trim();
  if (vertical !== 'ecommerce' || query.length < 2) return response;
  const priceOf = (o: any) => Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? o.prices?.listPrice ?? 0) || 0;
  // Department browse (owner 29 Oct): a tapped tab is a category, so the answer is judged
  // by category, never by the product-identity gate that turned "Gaming & PS5" into "must
  // contain the number 5" and left one lonely Reliance card.
  const dept = getEcomDepartment((input as any).browseDepartmentId) || resolveEcomDepartment(query);
  if (dept) {
    const kept = filterRowsForDepartment(response.results as any[], dept);
    if (kept.length !== response.results.length) {
      log.info('Search', 'Department browse filter (final)', {
        department: dept.label, before: response.results.length, kept: kept.length,
      });
    }
    response.results = backfillRowImages(kept as any[]) as any;
    response.results = collapseSellerVariants(response.results as any[], priceOf) as any;
    return response;
  }
  const gated = gateFeedProductRows(response.results as any[], query, priceOf);
  if (!gated.dropped.length) {
    response.results = backfillRowImages(response.results as any[]) as any;
    response.results = collapseSellerVariants(response.results as any[], priceOf) as any;
    return response;
  }
  log.info('Search', 'Withheld off-product e-commerce rows', {
    query: query.slice(0, 60),
    dropped: gated.dropped.length,
    reasons: gated.dropped.reduce((acc: Record<string, number>, d) => { acc[d.reason] = (acc[d.reason] || 0) + 1; return acc; }, {}),
    sample: gated.dropped.slice(0, 3).map((d: any) => String((d.row as any)?.title || '').slice(0, 50)),
    kept: gated.kept.length,
    path: String(response.state?.servedFrom || ''),
  });
  response.results = backfillRowImages(gated.kept as any[]) as any;
  response.results = collapseSellerVariants(response.results as any[], priceOf) as any;
  return response;
}

/**
 * REPEAT COOLDOWN (owner 27 Nov, production log: "Withheld off-product e-commerce rows" for the SAME query
 * 10 times in 20 s, and the hotels floor date gate re-running every 3 s).
 *
 * A poller, a warm pass and a client retry can all ask the identical question inside a few seconds. When that
 * question answers EMPTY, nothing is cached, so every repeat re-runs the whole pipeline: catalogue reads, floor
 * gates, worker fan-out and a DB write - for an answer that cannot have changed in three seconds. Measured on
 * production that was ~10 identical runs per 20 s per query.
 *
 * OWNER 28 Nov ("fix it", second log): the repeats continued - the hotels floor gate ran every ~2 s for the same
 * question (asked 2026-11-28, dropped 12, kept 28, ten times in 20 s) because only EMPTY answers were reused and
 * /api/scrape/live answers through awaitSettledAnswer, which re-ran the pipeline for every poll. A SETTLED answer
 * (pendingRefresh false) of any size is now reused. A pending answer is never memoized, so a cold search still
 * fills as its sources land, and freshness is untouched: the window is far shorter than any source TTL, and a
 * different query/vertical/city/pincode/date is a different key.
 */
const recentEmptyAnswers = new Map<string, { at: number; response: SearchResponse }>();  // settled answers, any size
const REPEAT_COOLDOWN_MS = Math.max(0, Number(process.env.T1S_REPEAT_COOLDOWN_MS ?? 15_000));
const REPEAT_MAP_LIMIT = 500;

/**
 * OWNER 8 Dec ("content ab pakka hai, timing thoda baaki hai"): build the catalogue floor and hand it straight back
 * so the ROUTE can answer with it, instead of waiting inside awaitSettledAnswer for the live sweep to settle.
 * Measured before this: 3.4s per search (about 1.2s for the floor plus a 2.2s settle wait) even though the floor
 * already carried the whole seller set (466 rows / 14 sellers). Nothing is loosened by taking this path:
 *  - the query is understood by the same deterministic parser (no AI call, so no extra latency);
 *  - the floor uses the same windows and the same date / city / relevance / route gates as runSearch;
 *  - the answer is labelled CACHED_VERIFIED with pendingRefresh true, so the client re-polls and picks up the
 *    settled live set - the sweep itself is never cancelled, the caller keeps it running in the background.
 */
/**
 * OWNER 8 Dec, second pass: the route's fast floor must NEVER pre-empt an answer that is already sitting in the
 * response cache. Measured after the first version shipped: "hotels in delhi" answered from the floor in 47 ms but
 * stayed at 3 sellers with pendingRefresh true forever, because the fast path returned before runSearch() could
 * replay the settled, complete answer the sweep had just cached. This peek lets the route see that cache first and
 * step aside (the normal path then answers from it, instantly and with every seller).
 */
export async function peekCachedAnswer(input: SearchInput): Promise<SearchResponse | null> {
  try {
    const vertical = String(input.vertical || '');
    if (!vertical) return null;
    const parsed: ParsedQuery = understandQuery(input.query, {
      pincode: input.pincode, city: queryCityOf(input), lat: input.lat, lng: input.lng,
    });
    parsed.vertical = vertical as any;
    if (input.travelDates?.depart) parsed.travelDates = { ...parsed.travelDates, depart: input.travelDates.depart, ...(input.travelDates.return ? { return: input.travelDates.return } : {}) };
    if (input.from?.trim() && input.to?.trim()) parsed.pudo = { from: input.from.trim().slice(0, 120), to: input.to.trim().slice(0, 120) };
    if (input.guests) parsed.parties = { ...parsed.parties, guests: input.guests };
    const key = buildCacheKey({
      rev: 7, vertical, q: input.query, pin: input.pincode, city: queryCityOf(input),
      dates: parsed.travelDates?.depart, ret: parsed.travelDates?.return,
      from: parsed.pudo?.from || '', to: parsed.pudo?.to || '',
      pax: parsed.parties?.passengers || parsed.parties?.guests,
      cfg: parsed.configuration ? JSON.stringify(parsed.configuration) : '',
    });
    const hit = (await cacheGet<SearchResponse>(key)).value;
    if (!hit || !(hit.results || []).length) return null;
    return hit;
  } catch { return null; }
}

export async function catalogueFloorAnswer(
  input: SearchInput,
  startMs = Date.now(),
): Promise<SearchResponse | null> {
  const vertical = String(input.vertical || '');
  if (!vertical) return null;
  let parsed: ParsedQuery = understandQuery(input.query, {
    pincode: input.pincode,
    city: queryCityOf(input),
    lat: input.lat,
    lng: input.lng,
  });
  parsed.vertical = vertical as any;
  if (input.from?.trim() && input.to?.trim()) parsed.pudo = { from: input.from.trim().slice(0, 120), to: input.to.trim().slice(0, 120) };
  if (input.travelDates?.depart) parsed.travelDates = { ...parsed.travelDates, depart: input.travelDates.depart, ...(input.travelDates.return ? { return: input.travelDates.return } : {}) };
  if (input.guests) parsed.parties = { ...parsed.parties, guests: input.guests };
  if (input.locality) parsed.location = { ...parsed.location, locality: input.locality };
  const w = floorWindows(vertical);
  const offers = await freshCatalogueOffers(vertical, input, parsed, w.strict, w.fallback)
    .catch(() => [] as any[]);
  if (!offers.length) return null;
  const answer = await progressiveCatalogueResponse(vertical, parsed, offers, startMs, true);
  // Same partner row every other answer path carries (finance verticals only; a no-op elsewhere).
  return answer;
}

/** Seller identity for coverage merging: "EaseMyTrip" and "easemytrip " are the same seller. */
function normSeller(v: any): string {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Rows the catalogue already holds for a seller this answer is missing, appended once each.
 * Pure on purpose: the merge rule is what the tests pin down, the async wrapper only fetches.
 */
export function mergeCatalogueRows(results: any[], extra: any[]): { rows: any[]; added: number } {
  const have = new Set(results.map((r) => normSeller(r?.provider)));
  const out = [...results];
  let added = 0;
  for (const row of extra || []) {
    const key = normSeller(row?.provider);
    if (!key || have.has(key)) continue; // never a second card for a seller already in the answer
    have.add(key);
    out.push(row);
    added += 1;
  }
  return { rows: out, added };
}

/**
 * OWNER 9 Dec 2026: "hotels mai agoda aata hai kabhi, kabhi airbnb aata hai pr sb ek time pr ni aa rahe hai".
 *
 * Measured the same day: each sweep is a race, so whichever partners finished inside the deadline made the answer
 * and the rest simply were not in it - Agoda one minute, Airbnb the next, and the device-backed sellers
 * (Goibibo/Booking/MMT/Hotels.com) only when a phone happened to be eligible at selection time. The seller set
 * therefore changed between two identical searches, which is what the owner is seeing.
 *
 * The catalogue already holds real, date-and-city gated rows for the sellers this sweep missed (that is what the
 * slow-source warmer is for). A SETTLED answer now unions those rows in - one card per seller, the live row always
 * winning - so the same search shows the same sellers every time. First paint is untouched: a pendingRefresh
 * answer returns exactly as before, because that path is the one measured in milliseconds.
 */
async function withCatalogueCoverage(input: SearchInput, answer: SearchResponse): Promise<SearchResponse> {
  try {
    if (answer.state?.pendingRefresh === true) return answer;
    const vertical = String(answer.query?.vertical || input.vertical || '');
    if (!vertical) return answer;
    const floor = await catalogueFloorAnswer(input, Date.now()).catch(() => null);
    const extra = (floor?.results || []) as any[];
    if (!extra.length) return answer;
    const merged = mergeCatalogueRows((answer.results || []) as any[], extra);
    if (!merged.added) return answer;
    return {
      ...answer,
      results: merged.rows as any,
      state: { ...(answer.state || {}), catalogueCoverage: merged.added },
    } as SearchResponse;
  } catch {
    return answer;
  }
}

/**
 * Quick-commerce and food exits carry the shopper's own delivery point, so the partner opens the shelf that can
 * actually reach them instead of the partner's default city.
 *
 * OWNER 10 Dec: "food delivery/10-min grocery deliverable to the user's area". Only the hosts that read lat/lng from
 * the URL are touched (see withDeliveryArea); everything else is returned byte-identical.
 */
function withDeliveryExits(input: SearchInput, answer: SearchResponse): SearchResponse {
  try {
    const vertical = String(answer.query?.vertical || input.vertical || '');
    if (vertical !== 'grocery' && vertical !== 'food') return answer;
    if (!input.lat && !input.lng && !input.pincode) return answer;
    const area = { lat: input.lat, lng: input.lng, pincode: input.pincode };
    let changed = 0;
    const results = (answer.results || []).map((o: any) => {
      const cur = String(o?.sellerUrl || '');
      if (!/^https?:\/\//i.test(cur)) return o; // already masked, or nothing to carry
      const next = withDeliveryArea(cur, area);
      if (next === cur) return o;
      changed += 1;
      return { ...o, sellerUrl: next };
    });
    if (!changed) return answer;
    return { ...answer, results: results as any, state: { ...(answer.state || {}), deliveryAreaRows: changed } } as SearchResponse;
  } catch {
    return answer;
  }
}

/**
 * A weak exit is one that does not take the user anywhere useful: no link at all, a Google search, or the partner's
 * bare homepage (which opens the partner's DEFAULT city - the "Indore search opens Mumbai" complaint).
 */
function isWeakExit(url: string): boolean {
  const v = String(url || '').trim();
  if (!v) return true;
  if (/google\.[a-z.]+\/search/i.test(v)) return true;
  try {
    const u = new URL(v);
    const path = u.pathname.replace(/\/+$/, '');
    if (path === '') return true;
    // MEASURED 10 Dec: EaseMyTrip's flight row carried /flights.html - a landing page with no route and no date,
    // which is exactly as useless as the homepage. These are the partners' generic entry pages, nothing deeper.
    const LANDING = new Set(['/flights', '/flights.html', '/flight', '/hotels', '/hotels.html', '/bus', '/bus-tickets', '/buses', '/flights/']);
    return LANDING.has(path.toLowerCase());
  } catch {
    return false; // a masked pointer or something we do not understand: leave it alone
  }
}

/**
 * OWNER 10 Dec ("deeplink ni hai bahut jagah" ... "movie or other vertical pr v kro"): hotels, flights, food and
 * grocery each got their exit fixed one by one; this is the same rule applied once, for every vertical. Only weak
 * exits are touched - a real deep link a parser captured (a BookMyShow buytickets page, a RedBus route page, a
 * product page) is never replaced, because it already carries the city, route or item.
 */
function remintWeakExits(input: SearchInput, answer: SearchResponse): SearchResponse {
  try {
    const vertical = String(answer.query?.vertical || input.vertical || '');
    const routeText = input.from && input.to ? `${input.from} to ${input.to}` : String(input.query || '');
    // OWNER 10 Dec (verified live): the app and the API send the city in `location.city`, while this builder read only
    // `input.city` - so the re-minted exit was built with NO city, which is a bare partner homepage again (Agoda/OYO
    // root, Ixigo /hotels). Measured on production: an Indore hotel answer whose rows carried a real Agoda
    // search?city=3177 URL still exited to https://www.agoda.com/. The city now comes from either shape.
    const city = String(input.city || (input as any).location?.city || '');
    const date = String(input.travelDates?.depart || '');
    const ret = String(input.travelDates?.return || '');
    let changed = 0;
    const results = (answer.results || []).map((o: any) => {
      const current = String(o?.sellerUrl || o?.seller_url || '');
      // A row can arrive already masked (/api/out?t=...) - measured on bus: the AbhiBus row's pointer target was the
      // bare homepage, so the weakness has to be judged on the DESTINATION, not on the pointer string.
      let judge = current;
      const tok = current.match(/[?&]t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)?.[1];
      if (tok) {
        try { judge = resolveMaskingPointer(tok)?.destination || current; } catch { judge = current; }
      }
      if (!isWeakExit(judge)) return o;
      const dest = merchantDeepLink(
        String(o?.seller || o?.vendor || o?.provider || o?.merchant || ''),
        String(o?.title || input.query || ''),
        vertical,
        { city, route: routeText, date, return: ret },
      );
      if (!dest) return o;
      changed += 1;
      return { ...o, sellerUrl: dest };
    });
    if (!changed) return answer;
    return { ...answer, results: results as any, state: { ...(answer.state || {}), remintedExits: changed } } as SearchResponse;
  } catch {
    return answer;
  }
}

export async function runSearch(input: SearchInput): Promise<SearchResponse> {
  const repeatKey = REPEAT_COOLDOWN_MS > 0 ? questionKeyOf(input) : '';
  if (repeatKey) {
    const hit = recentEmptyAnswers.get(repeatKey);
    if (hit && Date.now() - hit.at < REPEAT_COOLDOWN_MS) return hit.response;
  }

  const response = gateEcommerceResponse(input, await runSearchPipeline(input));
  // OWNER 21 Nov: "digihaat.in ko aap food delivery, 10 min grocery se hata do". Enforced at the single choke point
  // every caller passes through, so a cached catalogue row, a last-known-good snapshot or a response-cache replay
  // cannot put the partner back into a vertical the owner has scoped it out of. Nothing else about the response
  // changes: surviving offers keep their prices, ranks and reasons.
  const vertical = response.query?.vertical || input.vertical;
  const results = dropExcludedOffers(vertical, response.results || []);
  const answer = results.length === (response.results || []).length ? response : { ...response, results };
  // A settled answer carries every seller we already hold a real row for, not just the ones that won this race.
  const covered = await withCatalogueCoverage(input, answer);
  // Quick-commerce exits carry the shopper's own delivery point. Applied HERE, not inside finalizeLive, because a
  // catalogue-floor answer (servedFrom: 'catalogue') never passes through finalizeLive - measured 10 Dec: the
  // floor's Instamart row still opened with no lat/lng after the first attempt.
  const withArea = withDeliveryExits(input, covered);
  // A weak exit (no link, a Google search, or a bare partner homepage) is re-minted from the seller's own
  // search surface for THIS query, city, route and date - for every vertical, not just travel.
  const withExits = remintWeakExits(input, withArea);
  if (repeatKey && withExits.state?.pendingRefresh !== true) {
    if (recentEmptyAnswers.size > REPEAT_MAP_LIMIT) recentEmptyAnswers.clear();
    recentEmptyAnswers.set(repeatKey, { at: Date.now(), response: withExits });
  }
  return withExits;
}

export async function runSearchPolled(input: SearchInput, deadlineMs = 15_000): Promise<SearchResponse> {
  const deadline = Date.now() + deadlineMs;
  let best = await runSearch(input);
  while (Date.now() < deadline) {
    const latestPending = (best.state && best.state.pendingRefresh) === true;
    if (!latestPending) break;
    await new Promise((r) => setTimeout(r, 1_500));
    let next: SearchResponse;
    try { next = await runSearch(input); } catch { break; }
    // keep the fullest snapshot; a poll can never see fewer rows than the pipeline already produced
    if ((next.results || []).length > (best.results || []).length) best = next;
    if (next.state && next.state.pendingRefresh !== true) { if ((next.results || []).length > 0) best = next; break; }
  }
  return best;
}

async function runSearchPipeline(input: SearchInput): Promise<SearchResponse> {
  const totalStart = Date.now();

  // 1. QUERY UNDERSTANDING (deterministic core + optional AI assist)
  let parsed: ParsedQuery = understandQuery(input.query, {
    pincode: input.pincode,
    city: queryCityOf(input),
    lat: input.lat,
    lng: input.lng,
  });
  if (input.vertical) parsed.vertical = input.vertical as any;
  // Explicit PUDO labels (cab, owner 25 Oct): the app's granular picker sends
  // from/to directly; the cab worker prefers them over regex route extraction.
  if (input.from?.trim() && input.to?.trim()) parsed.pudo = { from: input.from.trim().slice(0, 120), to: input.to.trim().slice(0, 120) };
  if (input.travelDates?.depart) parsed.travelDates = { ...parsed.travelDates, depart: input.travelDates.depart, ...(input.travelDates.return ? { return: input.travelDates.return } : {}) };
  if (input.guests) parsed.parties = { ...parsed.parties, guests: input.guests };
  if (input.locality) parsed.location = { ...parsed.location, locality: input.locality };
  if (parsed.verticalConfidence < 0.6 || !parsed.vertical) {
    parsed = await aiAssistedUnderstanding(parsed);
  }
  const vertical = parsed.vertical || 'ecommerce'; // default browse vertical
  parsed.vertical = vertical;

  // DEPARTMENT BROWSE (owner 29 Oct: "tab pr click kr ke smart watch ya kuch v karo, pehle
  // to results nahi aata, phir jab aata hai tab sirf reliance ka bina image wala aa jata
  // hai. results har seller ka aana chahiye."). A tapped department label is a CATEGORY,
  // not a product: "Gaming & PS5" was read as a model number ("5"), "Audio & ANC" was
  // read as an accessory query, and a browse label never matches one product family, so
  // whichever single source answered fastest became the whole page. Resolve the label,
  // ask the marketplaces the term they actually answer ("mobile phone", not "Smartphones"),
  // and let the department filter - not the product-identity gate - judge the rows.
  const browseDept = vertical === 'ecommerce' ? resolveEcomDepartment(String(input.query || '')) : null;
  if (browseDept) {
    input = { ...input, query: browseDept.acquisition } as SearchInput;
    (input as any).browseDepartmentId = browseDept.id;
    parsed = understandQuery(input.query, { pincode: input.pincode, city: queryCityOf(input), lat: input.lat, lng: input.lng });
    if (input.vertical) parsed.vertical = input.vertical as any;
    parsed.vertical = vertical;
  }

  // OWNER 27 Nov ("abhi v result goa ka aa raha hai dusre city ka nahi, indore daala hoon phir v"): for hotels the
  // location field IS the destination - the page prints it as "Target: Chappan Dukan / MG Road (452001)". An
  // older client (and the web seed) still sends query "Goa" next to city "Indore", and the pipeline answered the
  // QUERY: 213 Goa hotels under an Indore header. The field the shopper set wins, in the search term and in the
  // destination gate alike, so this holds for every client including builds already installed.
  if (vertical === 'hotels' && parsed.location?.city) {
    const wantCity = String(parsed.location.city).trim();
    const asked = String(parsed.rawQuery || '');
    if (wantCity && !asked.toLowerCase().includes(wantCity.toLowerCase())) {
      parsed = { ...parsed, rawQuery: wantCity, entityName: wantCity };
      input = { ...input, query: wantCity } as SearchInput;
    }
  }

  const state: SearchStateFlags = {
    servedFrom: 'unavailable',
    sourcesAttempted: [],
    sourcesSucceeded: [],
    sourcesFailed: [],
    reusedCatalogue: false,
    triggeredRefresh: false,
  };

  // 2. CACHE L1/L2 — full search-response cache keyed by all offer-affecting dimensions (Section 8)
  const cacheKey = buildCacheKey({
    // CACHE REVISION: a cached SearchResponse is replayed verbatim, so it bypasses the
    // pipeline's filters entirely. Bumping this retires snapshots built by older logic
    // (v2 = the e-commerce product gate + colour-variant collapse of 28 Oct, which would
    // otherwise keep serving phone covers out of the cache until each TTL expired).
    // rev 3 (29 Oct): bus schedule repair — a cached answer built before it still holds
    // rows with an empty timing gap, and a cached SearchResponse is replayed verbatim.
    // rev 4 (2 Nov): the travel-date gate. MEASURED on production after this was written:
    // a 2026-12-03 flights search answered 26 rows dated 2026-11-02 and 7 dated 2026-11-03,
    // and a 2026-11-19 search answered 30 rows dated 2026-12-03 — a cached SearchResponse is
    // replayed VERBATIM, so snapshots minted before the gate existed kept handing back
    // another day's fares even though the live pipeline would have dropped them.
    // rev 5 (3 Nov): owner's cache-isolation rule - the key now also binds the RETURN date
    // (a 27-29 Nov hotel search and a 27-30 Nov one are different questions) and retires every
    // snapshot minted before the final answer gate existed.
    // rev 6 (3 Nov): cache-key isolation completed - the pickup/drop pair (cab) joins the key
    // alongside origin/destination-in-query + depart + return, and every snapshot minted before
    // that is retired, so no legacy answer can be replayed for an itinerary it never answered.
    // rev 7 (27 Nov): the hotels destination field overrides a stale seed query; cached answers built
    // before it still hold the Goa rows for an Indore search.
    rev: 7,
    vertical,
    q: input.query,
    pin: input.pincode,
    city: queryCityOf(input),
    dates: parsed.travelDates?.depart,
    ret: parsed.travelDates?.return,
    from: parsed.pudo?.from || '',
    to: parsed.pudo?.to || '',
    pax: parsed.parties?.passengers || parsed.parties?.guests,
    cfg: parsed.configuration ? JSON.stringify(parsed.configuration) : '',
  });

  const { ttlSec, staleSec } = searchCacheTtl(vertical);
  const cachedSearch = await cacheGet<SearchResponse>(cacheKey);
  // OWNER 27 Oct ("product naam daalo to kuch nahi aata"): the killer bug. A
  // 'still acquiring' marker and a transient zero-result snapshot were cached and then
  // replayed as the ANSWER (45s for empties, 6s for the marker) while a perfectly good
  // live pipeline was still running in the background. The product page makes ONE call,
  // so the user got an empty page even though Myntra/Flipkart/Ajio had rows 1s later.
  // A cached snapshot with no rows (or one that merely says "still acquiring") is NOT an
  // answer: evict it and fall through to the live/join path instead.
  const cachedValue = cachedSearch.value as SearchResponse | null;
  if (cachedValue && (((cachedValue.results || []).length === 0) || cachedValue.state?.pendingRefresh === true)) {
    cacheDel(cacheKey);
    log.info('Search', 'Evicted empty/still-acquiring cache entry, going live', { key: cacheKey, rows: (cachedValue.results || []).length });
  } else if (cachedValue) {
    const v = cachedValue as SearchResponse;
    // OWNER 2 Nov ("3 dec ka search hua to details 3 dec ka, 19 nov ka to sab 19 nov ka"):
    // the gate in finalizeLive cannot protect a replayed snapshot, and the measurements above
    // show stale snapshots really do carry another day's rows. Re-run the same check on the way
    // OUT of the cache; a row readable as a different date is removed, and if that empties the
    // snapshot we treat it as a miss and go live instead of serving wrong-day fares.
    const cacheGate = enforceRequestedTravelDate(v.results as any[], String(vertical), {
      depart: parsed.travelDates?.depart,
      return: parsed.travelDates?.return,
      checkin: (parsed.travelDates as any)?.checkin,
      checkout: (parsed.travelDates as any)?.checkout,
    }, { strictUndated: true, undatedAsPresence: false });
    const cachePriced = dropUnpricedRows(v.results as any[], String(vertical));
    if (cachePriced.dropped) {
      log.info('Search', 'cached price-less rows withheld', { vertical: String(vertical), dropped: cachePriced.dropped, kept: cachePriced.kept.length });
      v.results = cachePriced.kept as any;
      if (!v.results.length) cacheDel(cacheKey);
    }
    // OWNER 1 Dec 2026 ("Indore ki movie search Mumbai / NCR / Udaipur ke rows de rahi thi"):
    // the price and date gates both run on the way OUT of the cache, but the CITY gate only ever
    // ran on a fresh answer - so a replayed movie snapshot could still carry another city's
    // cinemas and fares. A film row names its city in its own URL, so the same gate is applied to
    // the replay; when it empties the snapshot the cache entry is dropped and the live paths below
    // answer instead of a wrong-city page.
    const cacheCity = enforceRequestedCity(v.results as any[], String(vertical), queryCityOf(input));
    if (cacheCity.dropped > 0) {
      log.info('Search', 'movies city gate dropped rows for another city (cache replay)', {
        vertical: String(vertical), city: queryCityOf(input),
        dropped: cacheCity.dropped, kept: cacheCity.kept.length, droppedCities: cacheCity.droppedCities,
      });
      v.results = cacheCity.kept as any;
      if (!v.results.length) cacheDel(cacheKey);
    }
    if (cacheGate.dropped > 0) {
      log.info('Search', 'cached rows dropped for answering a different travel date', {
        vertical: String(vertical), asked: normalizeTravelDate(parsed.travelDates?.depart) || '',
        dropped: cacheGate.dropped, kept: cacheGate.kept.length, droppedOn: cacheGate.droppedOn,
      });
      v.results = cacheGate.kept as any;
      if (!v.results.length) {
        cacheDel(cacheKey);
        log.info('Search', 'Cache snapshot held only other-day rows - going live instead', { key: cacheKey });
      }
    }
    // Honesty rule (Section 9): a replayed live result is CACHED_VERIFIED, never LIVE_VERIFIED.
    for (const o of v.results as any[]) {
      if (o.freshnessStatus === 'LIVE_VERIFIED') o.freshnessStatus = 'CACHED_VERIFIED';
      if (o.provenance) o.provenance.replayedFromCache = true;
    }
    v.state.servedFrom = 'cache';
    v.state.reusedCache = true;
    v.latencyMs = Date.now() - totalStart;
    v.totalSearchLatencyMs = v.latencyMs;
    // OWNER 2 Nov ("app me ek search se results nahi aate, 4-5 baar press karna
    // padta hai"): a cached answer that still says pendingRefresh was replayed
    // verbatim even while the SAME key's pipeline was busy finishing a much richer
    // set, so every poll in the app handed back the thin first snapshot (measured:
    // 9 rows for ~15s while the pipeline had 129 ready). A poll now waits briefly
    // for the running pipeline and returns its finished answer the moment it lands;
    // if it is still working, the cached snapshot is served as before.
    if (v.state?.pendingRefresh) {
      const busy = inflightPipelines.get(cacheKey);
      if (busy) {
        const settled = await Promise.race([
          busy.then((r) => r, () => null),
          new Promise<SearchResponse | null>((res) => setTimeout(() => res(null), 2500)),
        ]);
        if (settled) {
          for (const o of settled.results as any[]) {
            if (o.provenance) o.provenance.replayedAfterPipeline = true;
          }
          settled.latencyMs = Date.now() - totalStart;
          settled.totalSearchLatencyMs = settled.latencyMs;
          cachePut(cacheKey, settled, ttlSec, staleSec);
          if (!settled.state.pendingRefresh) forgetPending(pollKey([vertical, input.query, input.city, input.pincode, parsed.travelDates?.depart]));
          return settled;
        }
      }
    }
    // Stale-while-revalidate: serve instantly, refresh prices in the background (once per key).
    if (!cachedSearch.fresh) {
      revalidateInBackground(cacheKey, ttlSec, () => runLivePipeline(input, parsed));
    }
    // An empty-but-present snapshot means the gate removed every other-day row above: fall
    // through to the live paths so the user gets the requested date or an honest scan state,
    // never a blank page built from a dropped cache entry.
    if (v.results.length) return v;
  }

  // PROGRESSIVE COLD-START: same query already acquiring? Serve catalogue rows
  // honestly with pendingRefresh so clients keep polling instead of spawning work.
  const running = inflightPipelines.get(cacheKey);
  if (running) {
    // PROGRESSIVE POLL (owner 22 Oct, 'sab verticals slow'): a re-poll must NEVER
    // block on the full pipeline (that was a 10-30s hang per poll on slow
    // verticals). Wait at most 600ms for the pipeline to finish; otherwise serve
    // the newest live partial snapshot first (rows grow as sources land), then
    // fresh catalogue rows. Each poll is fast AND shows more than the last one.
    type R = { kind: 'full'; r: SearchResponse } | null;
    const early = await Promise.race([
      running.then((r): R => ({ kind: 'full', r }), (): R => null),
      new Promise<R>((res) => setTimeout(() => res(null), 600)),
    ]);
    if (early && early.kind === 'full') return early.r;
    const memo = inflightPartials.get(cacheKey);
    if (memo && memo.snap.results.length > 0) {
      if (!memo.response) {
        const ctx = await buildLiveCtx(parsed, input);
        const partial = await finalizeLive(Date.now(), input, parsed, ctx, memo.snap, false);
        if (partial.results.length > 0) {
          partial.state.pendingRefresh = true;
          memo.response = partial;
        }
      }
      if (memo.response) return memo.response;
    }
    // OWNER 28 Oct ('results kabhi aate hain kabhi nahi'): this branch called the floor with
    // its DEFAULT one-hour window while a pipeline was in flight, so a poll that arrived between
    // cache expiry and acquisition got ZERO rows ('servedFrom: unavailable') even though 267
    // hotel rows were sitting in MySQL. Same windows as the real floor now.
    const w = floorWindows(vertical);
    const offers = await freshCatalogueOffers(vertical, input, parsed, w.strict, w.fallback);
    if (offers.length >= 1) return await progressiveCatalogueResponse(vertical, parsed, offers, totalStart, true);
    // Owner 23 Oct: 'this caller waits' hung polls 30-40s on ecom cold searches —
    // the app's poll timer then died on its HTTP timeout and results never painted.
    // Serve the honest still-acquiring marker (pendingRefresh keeps the app polling;
    // rows land via the partial memo above as sources settle).
    return await stillAcquiringResponse(parsed, totalStart);
  }
  // Speed (27 Oct): the honest catalogue floor is looked up ONCE, in parallel with the
  // race below, so the cold answer never pays an extra DB round-trip after the timer.
  const windows = floorWindows(vertical);
  const floorPromise = freshCatalogueOffers(
    vertical, input, parsed, windows.strict, windows.fallback,
  ).catch(() => [] as NormalizedOffer[]);
  // Cold but catalogue has fresh rows: return them instantly, acquire live in background.
  {
    const offers = await floorPromise;
    if (offers.length >= 1) {
      const pipeline = runLivePipeline(input, parsed)
        .then((response) => {
          const { ttlSec: t, staleSec: st } = searchCacheTtl(vertical);
          // Empty live result: negative-cache only briefly. Fix 1 evicts it on read anyway,
          // so a source flake costs the user one extra acquisition, never an empty page.
          if (response.results.length === 0) cachePut(cacheKey, response, 12, 12);
          else { const bs = busSelfHealTtl(vertical, response, t, st); const bt = thinResultTtl(response, bs.ttlSec, bs.staleSec); cachePut(cacheKey, response, bt.ttlSec, bt.staleSec); }
          return response;
        })
        .finally(() => { inflightPipelines.delete(cacheKey); pipelineByQuestion.delete(questionKeyOf(input)); });
      inflightPipelines.set(cacheKey, pipeline);
      pipelineByQuestion.set(questionKeyOf(input), pipeline);
      pipeline.catch(() => {}); // never crash the caller on a background failure
      return await progressiveCatalogueResponse(vertical, parsed, offers, totalStart, true);
    }
  }

  // FIRST-PAINT COLD PATH (owner 22 Oct, 'any vertical's results within 2-3s'):
  // a fully cold query no longer blocks on the slowest source. The FULL live
  // pipeline keeps acquiring and caches the complete set (as before); we race it
  // against a 2.2s first-paint deadline. If at least one source has already
  // returned real rows by then, the partial snapshot is finalized and served
  // with pendingRefresh so clients re-poll and pick up the completed response.
  // Nothing is invented: every row is a live acquisition, just from the sources
  // that finished so far; slower sources land seconds later via the client top-up.
  // If nothing real has arrived by the deadline we keep waiting for the full
  // pipeline — an honest wait, never a fabricated instant answer.
  // OWNER 27 Oct ("1 second ke andar results"): when the caller states a first-paint
  // ceiling, EVERY stage honours it — the first race included, not just the late deadline.
  // Leaving this at 2.2s let a cold product search take 2.4s even though the route asked
  // for 900ms. 150ms is reserved for the catalogue floor lookup that follows the race.
  const reqDeadlineMs = Math.max(250, Number((input as any).coldDeadlineMs) || 0);
  // Owner rule (27 Oct): the 3s promise is a single budget (latencyBudget.ts), so the
  // no-caller-deadline path is bounded by it too instead of its own 2.2s literal.
  const FIRST_PAINT_MS = reqDeadlineMs
    ? Math.max(250, reqDeadlineMs - 150)
    : (Number(process.env.T1S_FIRST_PAINT_MS) || firstPaintMs());
  const partialRef: { current: AcquisitionOutcome | null } = { current: null };
  // FIRST-LIVE-ROW signal (owner 22 Oct, 'sab verticals slow'): slow verticals
  // (hotels 5-15s per source) never had a row inside a fixed 2.2s window, so the
  // first paint degenerated to waiting for the FULL pipeline (30s spinners on a
  // first-ever hotel city). Now the first real row is a RACE LEG: the moment any
  // source settles with offers we paint immediately instead of idling to a timer.
  let firstRowResolve: ((snap: AcquisitionOutcome) => void) | null = null;
  const firstRow = new Promise<RaceOutcome>((resolve) => {
    firstRowResolve = (snap) => resolve({ kind: 'partial', snap });
  });
  const full = runLivePipeline(input, parsed, {
    onPartial: (snapshot) => {
      if (snapshot.results.length > 0) {
        partialRef.current = snapshot;
        inflightPartials.set(cacheKey, { snap: snapshot, response: null });
        if (firstRowResolve) { const r = firstRowResolve; firstRowResolve = null; r(snapshot); }
      }
    },
  })
    .then((response) => {
      // Cache-poisoning guard: a transient zero-result search (worker timeouts, edge-gate
      // sampling on a cold IP) must NOT be replayed for the normal fresh/stale window —
      // that is how users saw "only 2 flights" or empty feeds for 15 minutes. Empty
      // responses are cached briefly (45s) so the very next search re-acquires live,
      // while per-source rate limits still bound the retry pressure.
      if (response.results.length === 0) {
        cachePut(cacheKey, response, 12, 12);
      } else {
        const bs = busSelfHealTtl(vertical, response, ttlSec, staleSec);
        const bt = thinResultTtl(response, bs.ttlSec, bs.staleSec);
        cachePut(cacheKey, response, bt.ttlSec, bt.staleSec);
      }
      return response;
    })
    .finally(() => { inflightPipelines.delete(cacheKey); inflightPartials.delete(cacheKey); pipelineByQuestion.delete(questionKeyOf(input)); });
  inflightPipelines.set(cacheKey, full);
  pipelineByQuestion.set(questionKeyOf(input), full);
  full.catch(() => {}); // background pipeline failure never crashes this caller
  // The full pipeline persists every offer; the partial path must not double-write.
  const servePartial = async (): Promise<SearchResponse | null> => {
    const snapshot = partialRef.current;
    if (!snapshot || snapshot.results.length === 0) return null;
    const ctx = await buildLiveCtx(parsed, input);
    const partial = await finalizeLive(Date.now(), input, parsed, ctx, snapshot, false);
    if (partial.results.length === 0) return null;
    partial.state.pendingRefresh = true;
    return partial;
  };
  type RaceOutcome = { kind: 'full'; r: SearchResponse } | { kind: 'partial'; snap: AcquisitionOutcome } | { kind: 'timer' };
  const early: RaceOutcome = await Promise.race([
    full.then((r): RaceOutcome => ({ kind: 'full', r })),
    firstRow,
    new Promise<RaceOutcome>((resolve) => { setTimeout(() => resolve({ kind: 'timer' }), FIRST_PAINT_MS); }),
  ]);
  if (early.kind === 'full') return early.r;
  if (early.kind === 'partial') {
    const p = await servePartial();
    if (p) return p; // a source settled fast: paint NOW, top up in the background
  }
  // FIRST-PAINT FLOOR (owner 22 Oct, 'kaise v fix kro'): the deadline hit without
  // a live row — serve honest, relevance-gated CATALOGUE rows instead of hanging
  // on a spinner while the live pipeline finishes behind pendingRefresh. Travel
  // prices go stale fast, so they borrow only up to 60 min; product/finance
  // offers change slowly and borrow up to 24h. Every row is CACHED_VERIFIED
  // (replayedFromCache), nothing is invented; the top-up replaces them with
  // live prices seconds later.
  const floorOffers = await floorPromise;
  if (floorOffers.length > 0) {
    return await progressiveCatalogueResponse(vertical, parsed, floorOffers, totalStart, true);
  }
  // Nothing to borrow either: no fixed second timer — the moment the FIRST real
  // live row lands (or the full pipeline completes) we return. A cold hotel city
  // paints when its first source settles instead of after the whole pipeline.
  type ColdOutcome = { kind: 'full'; r: SearchResponse } | { kind: 'partial'; snap: AcquisitionOutcome } | { kind: 'deadline' };
  // HARD 3.2s deadline (owner 23 Oct, '3 second tho 30 sec kyun'): nothing real has
  // arrived by now AND the catalogue had nothing honest to borrow. Waiting for the
  // first live row unbounded meant 30-40s hangs (all sources slow/gated at once).
  // At the deadline we serve whatever partial rows exist; if none, the honest
  // pendingRefresh marker — the app's 2s polls then stream rows in progressively.
  // Deadline is measured from the START of the search (not from after the floor
  // lookup) so the whole cold path answers in ~3s, matching the app loader countdown.
  const COLD_DEADLINE_MS = Math.max(300, Number(input.coldDeadlineMs) || Number(process.env.T1S_COLD_DEADLINE_MS) || resultDeadlineMs());
  const deadlineRemaining = Math.max(0, COLD_DEADLINE_MS - (Date.now() - totalStart));
  const next: ColdOutcome = await Promise.race([
    full.then((r): ColdOutcome => ({ kind: 'full', r })),
    firstRow as Promise<ColdOutcome>,
    new Promise<ColdOutcome>((resolve) => { setTimeout(() => resolve({ kind: 'deadline' }), deadlineRemaining); }),
  ]);
  if (next.kind === 'full') return next.r;
  const p2 = await servePartial();
  if (p2) return p2;
  // No live row by the deadline: return the honest marker instead of a 30s hang.
  // The full pipeline keeps acquiring and caches the completed set (zero-result
  // guard applies); the client's next polls pick it up.
  const marker = await stillAcquiringResponse(parsed, totalStart);
  // OWNER 27 Oct: do NOT cache the marker. Caching it made the next request take the
  // cache branch (returning the empty marker) instead of joining the pipeline that is
  // still fetching — the exact reason results never appeared.
  return marker;
}

/** Shared acquisition context (state flags + catalogue supplements + sources). */
interface LiveCtx {
  state: SearchStateFlags;
  vertical: string;
  enabledSources: SourceConfig[];
  catalogueOffers: NormalizedOffer[];
  eligibleCount: number;
  hasEligibleFresh: boolean;
}

async function buildLiveCtx(parsedIn: ParsedQuery, input: SearchInput): Promise<LiveCtx> {
  const parsed = parsedIn;
  const vertical = parsed.vertical || 'ecommerce';
  parsed.vertical = vertical;

  const state: SearchStateFlags = {
    servedFrom: 'unavailable',
    sourcesAttempted: [],
    sourcesSucceeded: [],
    sourcesFailed: [],
    reusedCatalogue: false,
    triggeredRefresh: false,
  };

  // 3. L3 CATALOGUE — eligible fresh, verified results returned first (Section 6)
  const reqDate = String(parsed.travelDates?.depart || '').slice(0, 10);
  const catalogueRows = await findCatalogueOffers(vertical, {
    pincode: input.pincode,
    city: queryCityOf(input),
    limit: 40,
    date: reqDate || undefined,
  });
  const now = Date.now();
  const ageOk = catalogueRows.filter((r) => {
    const ageSec = (now - new Date(r.fetched_at).getTime()) / 1000;
    return ageSec < 3600 && r.validation_status !== 'INVALID';
  });
  // OWNER 1 Nov ("flight mai 5 Nov choose kiya, data 2 Nov ka milta hai — sab vertical
  // mai"): the catalogue lookup is vertical+city, so rows mined for ANOTHER travel date
  // were replayed as if they answered this one, and rows carried no attributes at all so
  // even their own date was invisible. Rows are now date-checked: a dated row for a
  // different date is dropped, and an undated row is only kept for non-date verticals.
  // A thinner first paint is the honest answer; live sources then fill the chosen date.
  // OWNER 4 Dec (production log: `catalogue rows dropped for a different travel date
  // {"vertical":"cab","reqDate":"2026-12-05","dropped":40,"kept":0}` on every cab search): a cab row's date is the
  // day its fare was OBSERVED, not a date the fare only applies to - an Indore to Bhopal cab costs the same
  // tomorrow. Treating cab as date-answering threw away every stored cab row and was a direct cause of the empty
  // cab screen. Flights, hotels and bus stay date-gated exactly as before.
  const dateSensitive = ['flights', 'hotels', 'bus'].includes(String(vertical));
  const dateOf = (r: any): string => {
    const a = parseCatalogueAttributes(r?.attributes);
    const raw = String(a.travel_date || a.date || a.checkin || a.check_in || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
  };
  const eligible = !dateSensitive || !reqDate
    ? ageOk
    : ageOk.filter((r) => dateOf(r) === reqDate);
  const droppedForDate = ageOk.length - eligible.length;
  if (droppedForDate > 0) {
    log.info('Search', 'catalogue rows dropped for a different travel date', {
      vertical, reqDate, dropped: droppedForDate, kept: eligible.length,
    });
  }
  const catalogueOffers = (String(vertical) === 'flights'
    // Cold-start paint (owner 28 Oct): enrich the catalogue floor as well, so the
    // very first cards already show timings we learned earlier for that flight.
    ? enrichFlightSchedules(eligible.map((r) => rowToOffer(r, false)) as any)
    : eligible.map((r) => rowToOffer(r, false))) as NormalizedOffer[];

  // 4. INCREMENTAL TARGETED REFRESH — only if the catalogue is thin or aging (Section 7)
  const hasEligibleFresh = catalogueOffers.length > 0;
  const enabledSources = selectSources(parsed);
  state.reusedCatalogue = hasEligibleFresh;
  state.triggeredRefresh = !hasEligibleFresh || eligible.length < 5;

  return { state, vertical, enabledSources, catalogueOffers, eligibleCount: eligible.length, hasEligibleFresh };
}

/** Steps 6-11 of the pipeline: parse/normalize acquired results, combine with the
 *  catalogue, run the vertical engine, attach deep links, rank, build the response.
 *  Shared by the FULL pipeline and the FIRST-PAINT partial path (persist=false —
 *  the full pipeline that is still running performs the canonical DB writes). */

/**
 * CATALOGUE RESCUE (owner 24 Nov: "aertrip ko dikhao website and flutter app mai ab").
 *
 * WHY THIS EXISTS: Aertrip answers, reports success and its rows are PERSISTED — but it answers in ~4 s,
 * and the first answer snapshot for a route+date is taken before that. That snapshot becomes the cached
 * answer, so every later poll (site and app) replays a set that never contained Aertrip: the seller looks
 * successful and invisible at the same time, and a live-pass-only repair cannot help because those offers
 * never entered the pass. This is therefore exported and applied on EVERY answer exit, cached or live.
 *
 * Honesty: it restores the seller's OWN freshest persisted row for the same route+date (max 3 h old, real
 * positive price, date must match). Nothing is invented, and the date/route/price gates still run after.
 */
export async function rescueLateSellers(opts: {
  vertical: string;
  combined: any[];
  liveOffers: any[];
  succeeded: string[];
  query: string;
  depart: string;
}): Promise<any[]> {
  const { vertical, combined, liveOffers, succeeded, query } = opts;
  if (String(vertical) !== 'flights' || !Array.isArray(combined)) return combined;
  try {
    const sellersInAnswer = new Set(
      combined.map((o) => String(o?.seller || o?.vendor || '').toLowerCase().trim()).filter(Boolean),
    );
    const missingSources = (succeeded || []).filter(
      (id) => !(liveOffers || []).some((o) => String(o?.provenance?.sourceId || '') === id),
    );
    // Do not bail out just because this answer's success list looks complete: the served (cached) answer is
    // exactly the one that lost Aertrip, so its list can be clean while the seller is absent. The only
    // question that matters is whether Aertrip has a row here.
    if (!missingSources.length && sellersInAnswer.has('aertrip')) return combined;
    // The requested date can arrive empty at an exit that only carries a cached answer. Falling back to the
    // date the answer's own rows carry keeps the repair pointed at the SAME date instead of letting the
    // worker default to '+7 days', whose rows the date gate would then correctly throw away.
    const asked = String(opts.depart || '').slice(0, 10)
      || String((combined.find((o: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(o?.travel?.date || '')))?.travel?.date) || '').slice(0, 10);
    const routeTerms = String(query || '')
      .toLowerCase()
      .replace(/\bflights?\b|\bto\b/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3)
      .slice(0, 3);
    const { findCatalogueOffers } = await import('../catalogue/catalogueService');
    // The title-term lookup is what hid Aertrip in the first place: its rows are titled by airline and flight
    // number ("IndiGo 6E-6972 IDR to DEL"), so `title LIKE '%indore%'` never matched them even though the row
    // is a perfect IDR->DEL fare for the requested date. The rescue therefore also reads the newest flights
    // rows with NO title filter and selects by source_id + date instead - the columns that actually identify it.
    const byTerms = await findCatalogueOffers('flights', { queryTerms: routeTerms, limit: 120 });
    const bySource = await findCatalogueOffers('flights', { limit: 400 });
    const seenIds = new Set((byTerms as any[]).map((r) => String(r.id)));
    const rows = [...(byTerms as any[]), ...(bySource as any[]).filter((r) => !seenIds.has(String(r.id)))];
    const wanted = new Set(missingSources.length ? missingSources : ['w_flights_aertrip']);
    const picked = new Map<string, any>();
    for (const row of rows as any[]) {
      if (!wanted.has(String(row.source_id || ''))) continue;
      const seller = String(row.seller || row.vendor || '').toLowerCase().trim();
      if (!seller || sellersInAnswer.has(seller)) continue;
      const price = Number(row.effective_price ?? row.mandatory_total ?? 0);
      if (!(price > 0)) continue;
      const age = (Date.now() - new Date(row.fetched_at).getTime()) / 1000;
      if (!(age < 3 * 3600)) continue;
      let attrs: any = {};
      try { attrs = typeof row.attributes === 'string' ? JSON.parse(row.attributes) : (row.attributes || {}); } catch { attrs = {}; }
      const rowDate = String(attrs.travel_date || attrs['travel date'] || '').slice(0, 10);
      if (asked && rowDate && rowDate !== asked) continue;
      const seen = picked.get(seller);
      if (seen && price >= Number(seen.prices.effectivePrice)) continue;
      picked.set(seller, {
        id: `cat-${row.id}`,
        vertical: 'flights',
        title: String(row.title || ''),
        seller: String(row.seller || row.vendor || ''),
        vendor: String(row.vendor || row.seller || ''),
        brand: row.brand || undefined,
        sellerUrl: row.seller_url || undefined,
        prices: { currency: row.currency || 'INR', effectivePrice: price, mandatoryTotal: price, listPrice: price },
        travel: { route: attrs.route || '', date: rowDate || asked },
        attributes: attrs,
        availability: row.availability || 'unknown',
        freshnessStatus: row.freshness_status || 'FRESH',
        validationStatus: row.validation_status || 'PARTIAL',
        provenance: { sourceId: row.source_id, fetchedAt: row.fetched_at, sourceUrl: row.seller_url || undefined },
        // OWNER 8 Dec ("same date pr same airlines ka price alag bata raha hai makemytrip pr"): this catalogue row was
        // captured earlier and the card still said "Available now". The card now receives WHEN it was checked, plus the
        // price basis the source published, so a fare-calendar number is never read as that flight's exact quote.
        specs: (() => {
          const out: Record<string, string> = {};
          const ms = row.fetched_at ? new Date(String(row.fetched_at)).getTime() : NaN;
          if (Number.isFinite(ms) && ms > 0) {
            const mins = Math.max(0, Math.round((Date.now() - ms) / 60_000));
            out.checked = mins < 60 ? `checked ${mins} min ago` : `checked ${Math.round(mins / 60)}h ago`;
            out['checked at'] = new Date(ms).toISOString();
          }
          const basis = attrs.price_basis || attrs.fare_detail || '';
          if (basis) out['price basis'] = String(basis);
          return out;
        })(),
      });
    }
    // LAST RESORT, AND THE ONE THAT ACTUALLY WORKS (owner 24 Nov, third time of asking: "jaise cleartrip,
    // ixigo aa raha hai waise hi aertrip v aana chaiye"). Everything above depends on a row that was written
    // somewhere else: the sweep's snapshot, the catalogue, another Passenger instance. Aertrip's own worker
    // is right here and answers in ~4 s, so when the seller is still missing the answer fetches it directly,
    // exactly like Cleartrip's rows arrive - no persistence, no cache, no cross-instance assumption.
    // Memoised 10 minutes per route+date so a poll loop costs one fetch, not one per poll.
    if (!sellersInAnswer.has('aertrip')) {
      try {
        const key = `aertrip|${routeTerms.join('-')}|${asked}`;
        const memo = ((globalThis as any).__t1sAertripMemo ||= new Map<string, { at: number; rows: any[] }>());
        let direct = memo.get(key);
        if (!direct || Date.now() - direct.at > 10 * 60_000) {
          const { flightsWorker } = await import('../workers/verticals/flights');
          const { getSource } = await import('../sources/registry');
          const { normalizeOffer } = await import('../pipeline/normalization');
          const { computeEffectivePrice } = await import('../pipeline/pricing');
          const task: any = (flightsWorker.tasks as any[]).find((t: any) => t.sourceId === 'w_flights_aertrip');
          const source: any = getSource('w_flights_aertrip');
          if (task && source) {
            const raw: any[] = await task.run({
              query: { vertical: 'flights', rawQuery: query, travelDates: { depart: asked } },
              source,
            });
            const offers: any[] = [];
            for (const item of raw || []) {
              try {
                const o: any = normalizeOffer(item, source, 'flights');
                const band = computeEffectivePrice(o.prices?.fees, o.prices?.currency, {});
                o.prices = { ...o.prices, effectivePrice: band.effectivePrice, mandatoryTotal: band.mandatoryTotal };
                if (Number(o.prices.effectivePrice) > 0) offers.push(o);
              } catch { /* one bad row never costs the seller */ }
            }
            direct = { at: Date.now(), rows: offers };
            memo.set(key, direct);
            log.info('Search', 'Aertrip fetched directly for the answer', { rows: offers.length, date: asked });
          }
        }
        if (direct?.rows?.length) {
          for (const o of direct.rows) picked.set(String(o.seller || 'aertrip').toLowerCase(), o);
        }
      } catch (e: any) {
        log.debug('Search', 'Aertrip direct fetch skipped', { error: String(e?.message || e).slice(0, 120) });
      }
    }
    if (!picked.size) return combined;
    log.info('Search', 'catalogue rescue: restored rows for sellers whose sweep answer arrived late', {
      vertical, sellers: [...picked.keys()].slice(0, 6), sources: missingSources.slice(0, 6),
    });
    return [...combined, ...picked.values()];
  } catch (e: any) {
    log.debug('Search', 'catalogue rescue skipped', { error: String(e?.message || e).slice(0, 120) });
    return combined;
  }
}


/**
 * OWNER 27 Nov (third report of the same thing: hotels show Indore whatever destination is picked).
 * The hotels page sends the typed destination as the QUERY ("Goa") and the profile city in `city`
 * ("Indore"). Every catalogue lookup below asked for `city`, so the floor answered with Indore rows and
 * the page never changed. The typed city now wins wherever a city is needed, exactly like the live
 * workers already do (cityFromQuery), so both halves of the answer agree on the destination.
 */
function queryCityOf(input: any): string | undefined {
  const explicit = String(input?.city || '').trim();
  // OWNER 30 Nov 2026: a movie search for "Gunmaaster G9" in Indore came back with
  // location.city = "Gunmaaster" — the query's own first word was promoted to the city and the
  // caller's real city was thrown away. Every gateway call then looked for a city called
  // "Gunmaaster", found no sessions, and the card shipped unpriced. A place the query NAMES
  // ("hotels in goa") still wins; otherwise the city the caller supplied is the truth.
  const named = knownCityInText(String(input?.query || ''));
  if (named) return named;
  // OWNER 2 Dec 2026: an installed app can still carry a saved city that is really an address
  // ("Juni Indore Tahsil", "Tillore Khurd"), because that is what the geocoder handed it before the
  // reverse lookup was fixed. The city every worker is asked for is normalised here, so a stale
  // client keeps searching the right place without a new build.
  if (explicit) return canonicalCity(explicit) || explicit;
  const raw = String(input?.query || '');
  const cleaned = raw
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}[\/.-]\d{1,2}([\/.-]\d{2,4})?\b/g, ' ')
    .replace(/\b(hotels?|stays?|rooms?|resorts?|hostels?|villas?|in|near|at|for|book|booking|cheap|best|budget|luxury|tonight|night|nights|today|tomorrow|this|next|weekend|under|price|from|to|compare|search|find|show|get|see|and|with|the)\b/gi, ' ')
    .replace(/[^a-zA-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const city = cleaned.split(' ').filter((t) => t.length >= 3).slice(0, 3).join(' ').trim();
  if (city.length >= 3 && city.length <= 40) return city;
  return undefined;
}

async function finalizeLive(
  totalStart: number,
  input: SearchInput,
  parsed: ParsedQuery,
  ctx: LiveCtx,
  outcome: AcquisitionOutcome,
  persist = true,
): Promise<SearchResponse> {
  const { state, vertical, enabledSources, catalogueOffers, hasEligibleFresh } = ctx;
  let liveOffers: NormalizedOffer[] = [];
  if (enabledSources.length > 0) {
    state.sourcesAttempted = outcome.attempted;
    state.sourcesSucceeded = outcome.succeeded;
    state.sourcesFailed = outcome.failed.map((f) => ({ sourceId: f.sourceId, failureClass: f.failureClass, error: f.error }));

    // 6. PARSING → NORMALIZATION → MATCHING → PRICING → VALIDATION → FRESHNESS → EVIDENCE
    liveOffers = await processAdapterResults(outcome.results, parsed, persist);
    // DIAGNOSTIC (owner 24 Nov: "aertrip ka last mile fix aur w dikhe"): a source can answer, pass every
    // gate on its own, and still not appear in the answer. This counter says how many rows each source
    // actually produced BEFORE the date/route/price gates, so the exact stage a seller is lost at is
    // visible from the API instead of guessed.
    try {
      const counts: Record<string, number> = {};
      for (const o of liveOffers as any[]) {
        const k = String(o?.provenance?.sourceId || 'unknown');
        counts[k] = (counts[k] || 0) + 1;
      }
      (state as any).sourceRowCounts = counts;
    } catch { /* diagnostics never fail a search */ }
    // LAST PRICE MEMORY: remember what each source last charged in this vertical so a
    // later blocked/empty search can show "Last: ₹X · when" instead of nothing.
    recordSourcePrices(String(vertical), String(input.query || ''), liveOffers as any);
    state.sourcesFailed = enrichFailedWithLastPrice(String(vertical), state.sourcesFailed) as any;

    // SELLER MEMORY (owner 3 Nov: "ek search pr miss ni krna kissi ko v ... ye sb ka data humere
    // paas humesa rahe, sirf new price date wise ke liye mehnat kre"). Every seller that answered is
    // written under vertical|route|date, then any seller this pass did NOT deliver (slow, still
    // fetching, or gated right now) is restored from that memory so the seller set stops
    // flip-flopping. Restored rows keep their own travel date and prices and still go through the
    // date / city / price gates below, so memory can never introduce a wrong-date or priceless card.
    try {
      const memKey = {
        vertical: String(vertical),
        routeKey: routeKeyOf({ query: input.query, city: queryCityOf(input), pincode: (input as any).pincode }),
        dateKey: dateKeyOf(input.travelDates?.depart, input.travelDates?.return),
      };
      if (liveOffers.length) void saveSellerMemory(memKey, liveOffers as any[]);
      const snaps = await loadSellerMemory(memKey, Number(process.env.T1S_SELLER_MEMORY_TTL_MS || 0) || undefined);
      if (snaps.length) {
        const merged = mergeSellerMemory(liveOffers as any[], snaps);
        liveOffers = merged.offers;
        if (merged.restored.length) (state as any).sellerMemoryRestored = merged.restored;
      }
      (state as any).sellerMemoryKey = `${memKey.vertical}|${memKey.routeKey}|${memKey.dateKey}`;
    } catch { /* memory is an optimisation, never a failure path */ }
  } else {
    state.sourcesAttempted = [];
  }

  // 7. COMBINE: live results first (fresher), catalogue supplements without being relabeled
  // A catalogue replay of a listing that was just acquired live is strictly poorer (attributes are
  // not round-tripped), so it is dropped; catalogue rows only supplement listings live did not return.
  const liveIdentity = (o: NormalizedOffer) => `${o.vertical}|${o.title.toLowerCase()}|${o.seller.toLowerCase()}|${o.travel?.date || ''}|${o.travel?.route || ''}`;
  const liveKeys = new Set(liveOffers.map(liveIdentity));
  // Query-relevance gate (owner 22 Oct): the catalogue is vertical-wide, so a
  // fresh-but-unrelated batch (e.g. iPhones) must never supplement a watch/TV
  // query. Only rows sharing stemmed title tokens with the typed query replay.
  const supplementary = catalogueOffers.filter((o) => !liveKeys.has(liveIdentity(o)) && passesQueryRelevance(o, parsed));
  let combined = dedupeOffers([...liveOffers, ...supplementary]);

  // 7.05 TRAVEL-DATE CORRECTNESS (owner 2 Nov: "19-11-2026 search kiya, result 2-11-2026 ka").
  // Fare-calendar sources publish a whole month and, when the requested day is missing from that
  // month's grid, several parsers fall back to "the cheapest upcoming day" - which on 2 Nov is
  // often 2 Nov itself. The catalogue floor already date-checked its rows; this applies the same
  // rule to EVERY row in the feed whatever produced it (live source, catalogue replay, presence
  // card), for every date-answering vertical, so no parser can reintroduce a wrong-date card.
  {
    const gate = enforceRequestedTravelDate(combined as any[], String(vertical), {
      depart: parsed.travelDates?.depart,
      return: parsed.travelDates?.return,
      checkin: (parsed.travelDates as any)?.checkin,
      checkout: (parsed.travelDates as any)?.checkout,
    }, { strictUndated: true });
    if (gate.dropped > 0) {
      combined = gate.kept as any;
      log.info('Search', 'rows dropped for answering a different travel date', {
        vertical: String(vertical),
        asked: normalizeTravelDate(parsed.travelDates?.depart) || '',
        dropped: gate.dropped,
        kept: gate.kept.length,
        droppedOn: gate.droppedOn,
      });
    }
  }

  // 7.1 FLIGHT SCHEDULE COMPLETION (owner 28 Oct: "flight mai bahut aisa section
  // hai jo 1st card show kar raha hai, pr hume second card chahiye"): a live row
  // teaches the SAME flight number's timings to catalogue/presence rows, so cards
  // render with flight no + dep/arr + duration + non-stop. Only OBSERVED timings
  // are copied (server/common/flightSchedule.ts) — a flight with no known schedule
  // keeps its bare row and the feed orders it last instead of inventing times.
  if (String(vertical) === 'flights') {
    combined = enrichFlightSchedules(combined as any) as any;
  }

  // 7.5 SELLER PRESENCE (owner 22 Oct): mandatory flight sellers that are
  // IP-gated / circuit-backed-off still appear at app level with their own
  // route-prefilled search URL (monetized via /api/out). Honest rows — no
  // price claimed, skipped automatically the moment the seller's live rows
  // return. Ephemeral: never persisted, circuits and probes untouched.
  if (String(vertical) === 'flights') {
    // EMPTY_RESPONSE failures are honest "seller answered, no rows" outcomes
    // (health.ts policy, 23 Oct) — same as a succeeded source for presence
    // purposes: e.g. Akasa's fare calendar returning zero bookable days on a
    // route it does not fly must NOT spawn a "feed unreachable" card.
    const honestEmpty = (outcome.failed || [])
      .filter((f: any) => f.failureClass === 'EMPTY_RESPONSE')
      .map((f: any) => f.sourceId)
      // Owner 24 Oct OTA expansion: route-agnostic aggregators (BudgetAir,
      // Gotogate, FlightsMojo, ...) treat EMPTY_RESPONSE as "recipe not yet
      // captured", not "no service on this route" — their honest presence
      // card must survive (handled via showOnEmpty inside the builder).
      .filter((id: string) => !PRESENCE_SHOW_ON_EMPTY_IDS.has(id));
    {
      // Builder-level gate (owner 8 Dec): mandated sellers such as Yatra always get their labelled card.
      const presence = await buildFlightSellerPresence(parsed, combined, [...(outcome.succeeded || []), ...honestEmpty]);
      if (presence.length) combined = [...combined, ...presence];
    }

    // 7.6 FLIGHT TIME BACKFILL + HONEST HIDE (owner 30 Oct: "flight mai time ni aa
    // raha uska time le kr aao kaise v agar phir v naa aaye tho usko hide kr do jo
    // time naa de"). First try to GET the timings: one bounded live harvest of the
    // searched route+date teaches the schedule memory every carrier's dep/arr, and the
    // rows are filled from what a real source published. Whatever is still timeless is
    // then hidden (presence cards without a fare, and other verticals, are untouched).
    combined = await backfillFlightTimes(combined as any) as any;
    const timed = hideFlightRowsWithoutTimes(combined as any[]);
    if (timed.dropped.length) {
      noteFlightTimeDrop(String(vertical), timed.dropped, timed.kept.length);
      combined = timed.kept as any;
    }
  }

  // 7.85 EVERY ANSWERING SELLER IS REPRESENTED (owner 24 Nov: "aertrip ka last mile fix aur w dikhe").
  // A source can answer, validate, price and persist — and still be absent from the answer because one of
  // the later stages (schedule completion, backfill, hide, dedupe, memory merge) kept a different row for
  // that flight. Aertrip's 14 IDR-DEL fares did exactly that while reporting success. Whatever produced a
  // priced, in-date row in this sweep must keep at least its cheapest one in the answer: the row is the
  // same live data every other seller's card comes from, so nothing is invented by restoring it.
  try {
    const sellersInAnswer = new Set(
      (combined as any[]).map((o) => String(o?.seller || o?.vendor || '').toLowerCase().trim()).filter(Boolean),
    );
    const cheapestBySeller = new Map<string, any>();
    for (const o of (liveOffers as any[])) {
      const seller = String(o?.seller || o?.vendor || '').toLowerCase().trim();
      if (!seller || sellersInAnswer.has(seller)) continue;
      const price = Number(o?.prices?.effectivePrice ?? o?.prices?.fees?.basePrice ?? 0);
      if (!(price > 0)) continue;
      const date = String(o?.travel?.date || '').slice(0, 10);
      const asked = String((parsed.travelDates as any)?.depart || '').slice(0, 10);
      if (asked && date && date !== asked) continue; // never restore a wrong-date row
      const seen = cheapestBySeller.get(seller);
      const seenPrice = seen ? Number(seen?.prices?.effectivePrice ?? seen?.prices?.fees?.basePrice ?? 0) : Infinity;
      if (price < seenPrice) cheapestBySeller.set(seller, o);
    }
    if (cheapestBySeller.size) {
      for (const o of cheapestBySeller.values()) (combined as any[]).push(o);
      log.info('Search', 'restored a row for a seller the answer had lost', {
        vertical: String(vertical), sellers: [...cheapestBySeller.keys()].slice(0, 6),
      });
    }
  } catch { /* representation is best-effort, never a failure path */ }

  // 7.87 CATALOGUE RESCUE: see rescueLateSellers() below (applied on every answer exit).
  combined = await rescueLateSellers({
    vertical: String(vertical), combined: combined as any[], liveOffers: liveOffers as any[],
    succeeded: (state.sourcesSucceeded || []) as string[], query: String(input.query || ''),
    depart: String((parsed.travelDates as any)?.depart || ''),
  }) as any;

  // 7.9 MANUAL FINANCE INVENTORY (owner 27 Oct): entries the owner typed in the admin
  // panel (loans / credit cards / insurance / account) join the feed exactly like a
  // scraped row, so a gated source can never leave a vertical empty again.
  if (['loans', 'creditcards', 'insurance', 'account'].includes(String(vertical))) {
    try {
      const { liveManualFinanceOffers } = await import('../marketing/financeOffers');
      const manual = await liveManualFinanceOffers(String(vertical));
      if (manual.length) {
        const mapped = manual.map((m: any) => {
          let attrs: any = {};
          try { attrs = typeof m.attributes === 'string' ? JSON.parse(m.attributes) : (m.attributes || {}); } catch { attrs = {}; }
          return {
            id: `manual-${m.id}`,
            vertical: String(m.vertical),
            title: String(m.title || ''),
            seller: String(m.seller || m.title || ''),
            vendor: String(m.seller || m.title || ''),
            price: m.effective_price === null ? 0 : Number(m.effective_price),
            currency: 'INR',
            sellerUrl: attrs.affiliate_template
              // Owner 27 Oct: a manual finance entry can carry its OWN tracking
              // template — {url} is swapped for the real apply page so the user still
              // lands on the exact product, and the deeplink guard leaves it untouched.
              ? String(attrs.affiliate_template).replace(/\{url\}/g, encodeURIComponent(String(m.seller_url || '')))
              : String(m.seller_url || ''),
            imageUrl: attrs.image || undefined,
            attributes: { ...attrs, manual: 1 },
            freshnessStatus: 'LIVE_VERIFIED',
            validationStatus: 'VALID',
            sourceId: 'admin_manual',
            locationCity: m.location_city || null,
          } as any;
        });
        combined = [...mapped, ...combined];
        // OWNER 11 Nov: prove on every search that admin-typed finance entries actually joined the feed.
        log.info('Search', 'manual finance rows attached', { vertical, rows: mapped.length, ids: mapped.map((m: any) => m.id).slice(0, 5) });
      }
    } catch { /* manual inventory is optional — never break a vertical */ }
  }

  // 8. VERTICAL ENGINE — entity/query filtering + vertical-specific rules
  const engine = getVerticalEngine(vertical as any);
  const manualBefore = combined.filter((r: any) => String(r?.id || '').startsWith('manual-')).length;
  combined = await engine.execute(combined, parsed);
  if (manualBefore) {
    const manualAfter = combined.filter((r: any) => String(r?.id || '').startsWith('manual-')).length;
    log.info('Search', 'manual finance rows after vertical engine', { vertical, before: manualBefore, after: manualAfter });
  }

  // 8.5 PRODUCT GATE (owner 28 Oct: "iphone 18 search krta hoon tho kabhi iphone 18
  // pro aata hai kabhi kuch aur, consistent result nahi aata"). E-commerce used to
  // trust every live row as "fetched by this query", but marketplaces answer a phone
  // query with its back covers and knock-offs, and price-sorting put those Rs.599
  // accessories above the real Rs.1,64,900 phone. Live AND catalogue rows now pass
  // the same identity gate, so the same query always resolves to the same product
  // family instead of whatever the fastest source happened to return.
  // OWNER 1 Dec: grocery listings carry the same accessory problem (egg cartons for 'eggs', covers for 'milk'),
  // so the same identity gate now runs on grocery rows too.
  if ((String(vertical) === 'ecommerce' || String(vertical) === 'grocery') && (String(input.query || '').trim().length >= 2)) {
    const priceOfRow = (o: any) => Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? o.prices?.listPrice ?? 0) || 0;
    const dept = getEcomDepartment((input as any).browseDepartmentId);
    if (dept) {
      const before = combined.length;
      combined = filterRowsForDepartment(combined as any[], dept) as any;
      log.info('Search', 'Department browse filter', {
        department: dept.label, asked: input.query, before, kept: combined.length,
      });
      combined = collapseSellerVariants(combined as any[], priceOfRow) as any;
    } else {
    const gated = gateFeedProductRows(combined as any[], String(input.query), priceOfRow, { enforceNumbers: String(vertical) !== 'grocery' });
    if (gated.dropped.length) {
      log.info('Search', 'Withheld off-product e-commerce rows', {
        query: String(input.query).slice(0, 60),
        dropped: gated.dropped.length,
        reasons: gated.dropped.reduce((acc: Record<string, number>, d) => { acc[d.reason] = (acc[d.reason] || 0) + 1; return acc; }, {}),
        sample: gated.dropped.slice(0, 3).map((d: any) => String((d.row as any)?.title || '').slice(0, 50)),
        kept: gated.kept.length,
      });
    }
    combined = gated.kept as any;
    // Same query, same shop, different colour -> one card (owner 28 Oct: "iphone 18"
    // answered with 130 cards, mostly the same listing in Burgundy/Black/Silver).
    combined = collapseSellerVariants(combined as any[], priceOfRow) as any;
    }
  }

  // 8.7 RAPIDO PRICE GATE (owner 31 Oct: "intercity ride mai hide kro, aur city rides
  // mai dikhao results with price so simple"). Rapido publishes no intercity service and
  // its live city quotes can fail, so a Rapido card is shown only when it carries a real
  // fare; intercity searches carry no Rapido row at all. Applied centrally so a catalogue
  // replay or a cached row from an older build cannot reintroduce a priceless card.
  if (String(vertical) === 'cab') {
    // Intercity is already handled at the source (the Rapido worker returns no rows for a
    // two-city trip), so this central gate enforces the remaining rule: a Rapido card must
    // carry a real fare. Nothing here guesses city vs intercity from free text.
    const gated = gateRapidoRows(combined as any[]);
    if (gated.dropped.length) {
      log.info('Search', 'Hid Rapido rows without a fare (owner 31 Oct)', {
        dropped: gated.dropped.length, kept: gated.kept.length,
        reasons: gated.dropped.reduce((acc: Record<string, number>, d: any) => { acc[d.reason] = (acc[d.reason] || 0) + 1; return acc; }, {}),
        query: String(input.query || '').slice(0, 60),
      });
      combined = gated.kept as any;
    }
  }

  // 8.95 ONE CARD PER OFFER (owner 4 Dec: the app showed every cab twice - 7 Ola classes arrived as 14 rows).
  // By this point a listing can enter from the live sweep, the stored catalogue and the seller-presence restore, and
  // those copies differ in provenance (fetch time, travel date on a cab row) but not in what they offer. Identity is
  // seller + title + price, so a genuine second fare (a different class or price) is never merged away.
  {
    const seenOffer = new Set<string>();
    const uniqueRows = (combined as any[]).filter((o) => {
      const key = [
        String(o?.seller || o?.vendor || '').toLowerCase().trim(),
        String(o?.title || '').toLowerCase().replace(/\s+/g, ' ').trim(),
        String(o?.prices?.effectivePrice ?? o?.prices?.mandatoryTotal ?? o?.prices?.listPrice ?? ''),
      ].join('|');
      if (seenOffer.has(key)) return false;
      seenOffer.add(key);
      return true;
    });
    if (uniqueRows.length !== (combined as any[]).length) {
      log.info('Search', 'merged duplicate cards for the same offer', {
        vertical, before: (combined as any[]).length, after: uniqueRows.length,
      });
      combined = uniqueRows;
    }
  }

  // 9. AFFILIATE DEEP LINKS (Section 15)
  combined = await attachAffiliateDeepLinks(combined);

  // 10. RANKING — comparable offers only, explainable scores
  // 22 Oct: product verticals (grocery/food) never get a merchant logo in place of a
      // product photo — strip stale favicons first, then let fresh photos through.
      const branded = withCardArt(stripCardLogoStandIns(stripMerchantLogoFallbacks(withBrandImages(combined))));
      const ranked = rankOffers(await withProductImages(await withMerchantLogos(await withLenderLogos(branded))), { userPincode: input.pincode, userCity: input.city });

  // State determination — honest, never overclaims
  if (ranked.length === 0) {
    state.servedFrom = 'unavailable';
    state.honestNotice = enabledSources.length === 0
      ? 'No data sources are enabled and verified for this vertical yet. Real results appear once a source is configured and passes validation — we never show invented prices.'
      : 'All configured sources were attempted but returned no verified offers for this query. Partial or cached data appears only when it passes freshness rules.';
  } else if (state.sourcesSucceeded.length > 0) {
    state.servedFrom = 'live';
  } else if (hasEligibleFresh) {
    state.servedFrom = 'catalogue';
  } else {
    state.servedFrom = 'partial';
  }

  const response: SearchResponse = {
    query: parsed,
    results: ranked,
    state,
    latencyMs: Date.now() - totalStart,
    totalSearchLatencyMs: Date.now() - totalStart,
  };

  // Persist search metrics (Section 20 observability)
  void recordSearchMetrics(input, parsed, response);

  return response;
}

/** Full acquisition pipeline (cache miss / background refresh path). onPartial
 *  (owner 22 Oct) receives a live snapshot of the sources settled so far — the
 *  search layer uses it to answer cold queries with a FIRST-PAINT partial response
 *  while this pipeline keeps acquiring and caches the complete result. */
async function runLivePipeline(input: SearchInput, parsedIn?: ParsedQuery, hooks?: { onPartial?: (snapshot: AcquisitionOutcome) => void }): Promise<SearchResponse> {
  const totalStart = Date.now();
  let parsed: ParsedQuery = parsedIn ?? understandQuery(input.query, {
    pincode: input.pincode,
    city: queryCityOf(input),
    lat: input.lat,
    lng: input.lng,
  });
  if (input.vertical) parsed.vertical = input.vertical as any;
  if (input.travelDates?.depart) parsed.travelDates = { ...parsed.travelDates, depart: input.travelDates.depart, ...(input.travelDates.return ? { return: input.travelDates.return } : {}) };
  if (input.guests) parsed.parties = { ...parsed.parties, guests: input.guests };
  if (input.locality) parsed.location = { ...parsed.location, locality: input.locality };
  if (!parsedIn && (parsed.verticalConfidence < 0.6 || !parsed.vertical)) {
    parsed = await aiAssistedUnderstanding(parsed);
  }

  const ctx = await buildLiveCtx(parsed, input);
  let outcome: AcquisitionOutcome = { results: [], attempted: [], succeeded: [], failed: [] };
  if (ctx.enabledSources.length > 0) {
    // 5. PARALLEL INDEPENDENT SOURCE ACQUISITION (Section 5)
    // OWNER 4 Dec ("super fast mtlb 3s ke andar result aana chaiye"): this was a 42s acquisition budget, so even
    // when the route asked for a 2.2s answer the pipeline behind it kept the socket open for the slow tail and the
    // answer arrived at 15-27s anyway. Acquisition now stops at the fast budget and answers with what has landed;
    // the sources keep filling the same question and the next poll replays the finished seller set.
    // Cabs are the one vertical that cannot answer in 2s: every partner needs geocoding for both ends, an OSRM
    // road distance and then its own fare call (Ola rate card, Rapido guest fares, Uber city products), which
    // measured 4-6s. Cutting them at 2s returned DEADLINE_CUT for ola/uber/rapido and the screen said "no live
    // data" (owner 4 Dec: they must always come back). They get their own budget; every other vertical stays fast.
    const fastBudget = Number(process.env.T1S_FAST_SWEEP_MS) || 2_000;
    // OWNER 8 Dec ("partner like zepto, dmart, bigbasket is not showing"): the 2 s fast budget that
    // made every vertical snappy also guaranteed the quick-commerce sources could never answer -
    // Blinkit's app gateway, Zepto's AWS-WAF proof-of-work, BigBasket's listing API and Instamart all
    // need 3-8 s, so every one of them was cut with DEADLINE_CUT and the feed fell back to old
    // catalogue rows from a single seller. Grocery therefore gets a real acquisition budget, exactly
    // like cab. The visitor still gets an instant first paint (catalogue floor + pendingRefresh) and
    // the next poll replays the completed seller set.
    // OWNER 8 Dec ("goibibo, agoda aur baki sites v add kro ... humare mai abhi bahut partners ni hai"):
    // flights and hotels were falling through to the 2 s fast budget, and with 28 flight sources racing it the
    // MEASURED result was 24 of 27 cut as DEADLINE_CUT - only MakeMyTrip, Cleartrip and Ixigo ever answered, so the
    // seller list looked like a three-partner app. The partners were all registered and working; they never got time.
    // Flights and hotels therefore get their own acquisition budget again (their workers are built for ~20 s), and the
    // visitor still gets the catalogue floor instantly plus the completed seller set on the next poll.
    /**
     * OWNER 9 Dec 2026 ("test kr ke batao ab result aa raha hai ki nahi sb ka"): measured on production with a device
     * online, Goibibo, Booking.com, MakeMyTrip and Airbnb ALL ended as `DEADLINE_CUT (+12s budget)`. The jobs had been
     * dispatched to the phone (the pool log shows goibibo and booking fetch jobs firing), but the hotels sweep gives up
     * at 12s while those workers are built for 28-75s. The partners were never blocked; they were cut off mid-request.
     *
     * So when a phone can actually serve the gated partners, hotels and flights get the acquisition time their workers
     * were built for. The visitor does not wait for it: the first paint is still the catalogue floor or the cached
     * answer with pendingRefresh, and the next poll replays the completed seller set. With no phone online the budgets
     * stay exactly as they were, because nothing would use the extra time.
     */
    const deviceCanServe = (() => {
      try { return devicePoolHasOptedIn(); } catch { return false; }
    })();
    const verticalBudget = parsed.vertical === 'cab'
      // OWNER 10 Dec: 12s could never cover Ola (~39s cold) and Rapido (~39s cold), so a sweep kept
      // whichever source won the race and dropped the rest. With geocoding now cached the warm path is
      // seconds; this window covers the FIRST cold sweep so all three partners land together.
      ? (Number(process.env.T1S_CAB_SWEEP_MS) || 50_000)
      : parsed.vertical === 'grocery'
        ? (Number(process.env.T1S_GROCERY_SWEEP_MS) || 30_000)
        // OWNER 9 Dec ("all 13 verticals"): credit cards answered ZERO rows forever, on every fresh process, with
        // sourcesAttempted empty. Traced: the pipeline DOES select CardInsider/Paisabazaar/BankBazaar, but they were
        // being cut at the 2 s fast budget — CardInsider reads an issuer index and then card pages, which measures
        // 3-8 s — so every run produced DEADLINE_CUT, the empty answer was negative-cached, and the vertical could
        // never fill. Its sources are slow by nature and its prices do not move minute to minute, so it gets a real
        // acquisition budget like grocery/flights/hotels: the visitor still gets an instant first paint and the next
        // poll carries the cards.
        : parsed.vertical === 'creditcards'
          ? (Number(process.env.T1S_CREDITCARDS_SWEEP_MS) || 12_000)
        // OWNER 9 Dec ("har ecommerce search Flipkart, Amazon ... sabse poochti hai"): ecommerce was still on the 2 s
        // fast budget while it now asks 26 sources. Measured live: Flipkart was selected, started fetching and was cut
        // with DEADLINE_CUT every time, so an iPhone search answered with two ONDC rows. The same adapter run locally
        // returns 20 real items (Apple iPhone 15 128 GB at Rs 67,999) in a few seconds, so ecommerce gets a real
        // acquisition budget like grocery/flights/hotels; the visitor keeps the instant first paint and the next poll
        // carries the marketplaces.
        : parsed.vertical === 'ecommerce'
          ? (Number(process.env.T1S_ECOM_SWEEP_MS) || 14_000)
        : parsed.vertical === 'flights'
          ? (Number(process.env.T1S_FLIGHTS_SWEEP_MS) || (deviceCanServe ? 22_000 : 15_000))
          : parsed.vertical === 'hotels'
            // OWNER 9 Dec ("airbnb aata tha wo v ni aa raha"): Airbnb answers correctly but takes ~18s
            // (measured: 17 properties in 17.9s for Indore), so the 12s server sweep cut it every time and it
            // vanished from the answer while Agoda (2.8s) survived. Hotels now gets the same generous window on
            // the server as it already had for a device with a banked session.
            ? (Number(process.env.T1S_HOTELS_SWEEP_MS) || (deviceCanServe ? 26_000 : 25_000))
            // OWNER 9 Dec ("movies vertical mai result consistent ni hai, sirf bookmyshow batata hai ... muje sb
            // wala chahiye hr jagah"): movies was still on the 2s fast sweep, and a 2s wall only ever lets the
            // fastest source finish. Live Bhopal check, query "eetha": TicketNew, District and Cinepolis were all
            // cut at +2s and the answer carried ONE BookMyShow row, while a warm run of the same query showed
            // four sellers. Movies gets its own budget so every source that has the film can land.
            : parsed.vertical === 'movies'
              ? (Number(process.env.T1S_MOVIES_SWEEP_MS) || 20_000)
              : fastBudget;
    const deadlineAt = Date.now() + (Number(process.env.LIVE_SEARCH_BUDGET_MS) || verticalBudget);
    // Owner 24 Oct OTA expansion: flights now carries 37 registered sources
    // (incl. 6 new OTA probes); the old cap of 20 silently cut the newest ones.
    // Other verticals have far fewer sources, so this cap only widens flights.
    outcome = await acquireParallel(parsed, { maxSources: 40, deadlineAt, onPartial: hooks?.onPartial });
  }
  return finalizeLive(totalStart, input, parsed, ctx, outcome);
}

/** Adapter results → validated, persisted, evidence-backed offers. */
/** persist=false is used by the FIRST-PAINT partial path (owner 22 Oct): the rows
 * are real live acquisitions, but the FULL pipeline (still running) persists them
 * once it completes — no double INSERTs, one canonical write per offer. */
async function processAdapterResults(results: AdapterResult[], parsed: ParsedQuery, persist = true): Promise<NormalizedOffer[]> {
  const { getSource } = await import('../sources/registry');
  const out: NormalizedOffer[] = [];

  let processed = 0;
  for (const result of results) {
    const source = getSource(result.sourceId);
    if (!source) continue;
    for (const raw of result.rawItems) {
      // HTTP-PRIORITY YIELD (owner self-healing rule, 21 Oct): parsing/normalizing
      // hundreds of offers is synchronous CPU; on a throttled shared core that starved
      // every request (the "server up but 504s" wedge). Every 50 items hand the event
      // loop a full macrotask turn so pending HTTP is served while a search runs.
      if (++processed % 50 === 0) await new Promise((r) => setImmediate(r));
      try {
        // NORMALIZE
        const offer = normalizeOffer(raw, source, (parsed.vertical || 'ecommerce') as any);
        // Merge parsed location WITHOUT clobbering source-provided fields: understandQuery
        // emits explicit `undefined` values which a plain spread would use to erase
        // the offer's real city — breaking pickup/destination validation downstream.
        const parsedLoc = Object.fromEntries(
          Object.entries(parsed.location || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''),
        );
        offer.location = { ...offer.location, ...parsedLoc };

        // PRICING (fees + savings; only verified components subtract)
        const breakdown = computeEffectivePrice(offer.prices.fees, offer.prices.currency, { coupon: false, bank: false, cashback: false, giftCard: false });
        offer.prices.mandatoryTotal = breakdown.mandatoryTotal;
        offer.prices.effectivePrice = breakdown.effectivePrice;
        offer.prices.finalPayablePrice = breakdown.finalPayablePrice;
        offer.prices.listPrice = breakdown.listPrice;
        offer.prices.verifiedSavings = breakdown.verifiedSavings;

        // VALIDATION (Section 12 — per-vertical rules)
        const validation = validateOffer(offer, parsed);
        offer.validationStatus = validation.status;
        offer.confidence = validation.confidence;
        if (validation.status === 'INVALID') continue; // invalid offers are never surfaced

        // ENTITY / VARIANT / SELLER MATCHING (Section 10)
        const match = await resolveCanonicalEntity(offer);
        offer.canonicalEntityId = match.canonicalEntityId;
        offer.canonicalVariantId = match.canonicalVariantId;
        offer.matchState = match.matchState;
        offer.matchEvidence = match.matchEvidence;

        // FRESHNESS (Section 9) — genuinely live-acquired data, now validated
        const policy = source.freshnessPolicy;
        offer.freshnessStatus = computeFreshness(
          offer,
          { fetchedAt: raw.fetchedAt },
          policy,
          true,
          // Core-verified: no blocking failure and only non-blocking gaps (e.g. an unknown
          // delivery fee, which stays unknown — never invented). The price itself was just
          // acquired live, so it is LIVE_VERIFIED; the missing fee remains labelled unknown.
          validation.status === 'VALID' || validation.status === 'PARTIAL',
        );
        offer.provenance.validatedAt = new Date().toISOString();
        if (!isServable(offer.freshnessStatus)) continue;

        // PERSIST + PRICE HISTORY (Section 7)
        if (persist && source.permittedForRetention) {
          const rowId = await persistOffer(offer, raw, source);
          await recordPriceSnapshot(offer, rowId);
        }

        out.push(offer);
      } catch (e: any) {
        log.debug('Search', 'Offer processing rejected an item', { error: String(e).slice(0, 120) });
      }
    }
  }
  return out;
}

async function recordSearchMetrics(input: SearchInput, parsed: ParsedQuery, response: SearchResponse) {
  try {
    const { getStore } = await import('../common/db');
    await getStore().execute(
      `INSERT INTO searches (raw_query, vertical, detected_vertical, pincode, city, served_from, results_count, latency_ms, first_result_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.query.slice(0, 500), input.vertical || null, parsed.vertical, input.pincode || null,
        input.city || null, response.state.servedFrom, response.results.length, response.latencyMs, response.latencyMs],
    );
  } catch { /* observability is best-effort */ }
}

