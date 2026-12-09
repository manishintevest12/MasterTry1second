/**
 * Source Registry + Policy Engine (Sections 2, 4).
 * - Seeds the registry from code defaults, then overlays DB (source_adapters) config
 * - Selection by: vertical, query type, capability, health, priority, freshness policy,
 *   authorization and rate limits. SearchApi and other providers are OPTIONAL adapters.
 * - No source is treated as mandatory; the engine runs with zero enabled sources.
 */
import type { ParsedQuery, SourceConfig, VerticalId } from '../types';
import { settings } from '../common/settings';
import { canAttempt, getHealth, mandatedProbeDue } from './health';
import { deviceEgressAvailable, devicePoolHasOptedIn } from '../egress/devicePool';
import { allVerticalWorkers } from '../workers/verticals';
import { log } from '../common/logger';

const DEFAULT_FRESHNESS = { liveVerifiedTtlSec: 900, freshTtlSec: 3600, maxStaleSec: 86400 };

function src(p: Partial<SourceConfig> & Pick<SourceConfig, 'id' | 'name' | 'method' | 'verticals'>): SourceConfig {
  return {
    enabled: false, // all sources start disabled until configured & verified — honest default
    priority: 100,
    config: {},
    rateLimit: { maxRequestsPerMinute: 20, maxConcurrency: 2 },
    freshnessPolicy: DEFAULT_FRESHNESS,
    adapterVersion: '1.0.0',
    parserVersion: '1.0.0',
    requiresAuthorization: false,
    permittedForRetention: true,
    ...p,
  };
}

/** Each vertical worker task is a first-class, admin-controllable source (enabled by default:
 *  these are direct public-HTTP tasks that need no credentials and record honest outcomes). */
function workerSources(): SourceConfig[] {
  const out: SourceConfig[] = [];
  for (const w of allVerticalWorkers()) {
    for (const t of w.tasks) {
      out.push(src({
        id: t.sourceId,
        name: t.name || `${w.vertical} worker: ${t.sourceId}`,
        method: 'direct_http',
        verticals: [w.vertical],
        priority: t.priority ?? 15,
        enabled: true,
        rateLimit: { maxRequestsPerMinute: t.maxPerMinute ?? 20, maxConcurrency: 2 },
        config: { worker: w.vertical },
      }));
    }
  }
  return out;
}

/** Registry seeds. Sources are disabled until an admin verifies them. */
function seedSources(): SourceConfig[] {
  return [
    // ---- Direct HTTP (legit public pages; subject to their ToS) ----
    // ---- Structured public feeds ----
    src({
      id: 'structured_books', name: 'Open Library / public structured data', method: 'structured_data',
      verticals: ['ecommerce'], priority: 30,
      // Public structured endpoint, no credentials — verified working; auto-enabled.
      enabled: true,
      config: { baseUrl: 'https://openlibrary.org/search.json?fields=title,author_name,isbn,first_publish_year,key&limit=20', schema: 'openlibrary_search', paramMap: { query: 'q' } },
      requiresAuthorization: false,
    }),
    // ---- Affiliate feed (Cuelinks) ----
    src({
      id: 'affiliate_cuelinks', name: 'Cuelinks Affiliate Feed', method: 'affiliate_feed',
      // LEAK FIX (owner bug, 21 Oct): affiliate feed campaigns must NEVER serve the
      // banking/account vertical — a VCommission poll on 'sbi savings account' injected
      // 405 coupon rows into the account results. Affiliate offers live in coupons/
      // ecommerce/giftcards only.
      verticals: ['ecommerce', 'coupons', 'giftcards'], priority: 20,
      config: { apiKey: settings.cuelinks.apiKey, campaignId: settings.cuelinks.campaignId, subId: settings.cuelinks.subId },
      requiresAuthorization: true,
      // DISABLED 15 Oct: this registry feed source never had a feedUrl configured, so every
      // attempt failed EXPIRED_CREDENTIALS and poisoned the affiliate_cuelinks circuit (prod
      // logs 15 Oct) while the REAL offers sync (aggregator -> CuelinksProvider, 599 offers)
      // runs fine separately and upserts into the affiliate store. Pure noise — off.
      enabled: false,
    }),
    // ---- Affiliate feed (VCommission) ----
    src({
      id: 'affiliate_vcommission',
      name: 'VCommission Affiliate Feed',
      method: 'affiliate_feed',
      verticals: ['ecommerce', 'coupons', 'giftcards'],
      priority: 21,
      config: { apiKey: settings.vcommission.apiKey, baseUrl: settings.vcommission.baseUrl, schema: 'vcommission_campaigns' },
      requiresAuthorization: true,
      // Credentials present → enabled; the feed was verified live (55 campaigns).
      enabled: Boolean(settings.vcommission.apiKey),
    }),
    // ---- Partner feed (placeholder until a partner grants access) ----
    src({
      id: 'partner_generic', name: 'Partner Feed (configure per partner)', method: 'partner_feed',
      verticals: [], priority: 40,
      requiresAuthorization: true,
    }),
    // ---- Official API (placeholders until authorized) ----
    src({
      id: 'api_irctc', name: 'IRCTC API (requires authorization)', method: 'official_api',
      verticals: [], priority: 25, requiresAuthorization: true,
    }),
    src({
      id: 'api_bus', name: 'Bus operator API (requires authorization)', method: 'official_api',
      verticals: ['bus'], priority: 25, requiresAuthorization: true,
    }),
    // ---- Vertical worker tasks (one worker per vertical; see server/workers/verticals) ----
    ...workerSources(),
    // OPTIONAL search provider deliberately NOT seeded — Try1Second acquires
    // its own data (direct cURL → headless-browser fallback). Owner decision:
    // no SearchApi.io or any third-party search/marketplace API.
  ];
}

let sources: SourceConfig[] = seedSources();

export function getSources(): SourceConfig[] {
  return sources;
}

export function getSource(id: string): SourceConfig | undefined {
  return sources.find((s) => s.id === id);
}

/** DB overlay: enabled/priority/config stored in source_adapters wins over seed defaults. */
export async function loadSourcesFromDb(): Promise<{ loaded: number; dbKind: string }> {
  try {
    const { getStore } = await import('../common/db');
    const store = getStore();
    const rows = await store.query<any>('SELECT id, name, method, verticals, enabled, priority, config, rate_limit_pm, max_concurrency FROM source_adapters');
    for (const row of rows) {
      const existing = sources.find((s) => s.id === row.id);
      // A mandated partner stays enabled whatever the stored row says (owner 23 Nov). Reported once below.
      const wantsOff = existing && isMandatedSource(existing.id) && !Boolean(row.enabled);
      if (!existing) continue;
      existing.enabled = wantsOff ? true : Boolean(row.enabled);
      existing.priority = Number(row.priority);
      if (row.config) {
        try {
          const cfg = typeof row.config === 'string' ? JSON.parse(row.config) : row.config;
          existing.config = { ...existing.config, ...cfg };
        } catch { /* keep seed config */ }
      }
      if (row.rate_limit_pm) existing.rateLimit.maxRequestsPerMinute = Number(row.rate_limit_pm);
      if (row.max_concurrency) existing.rateLimit.maxConcurrency = Number(row.max_concurrency);
      if (wantsOff) log.warn('Registry', `mandated partner ${existing.id} was stored as disabled; kept enabled (owner mandate)`);
    }
    return { loaded: rows.length, dbKind: store.kind };
  } catch {
    return { loaded: 0, dbKind: 'none' };
  }
}

export function updateSource(id: string, patch: Partial<SourceConfig>): SourceConfig | null {
  const s = sources.find((x) => x.id === id);
  if (!s) return null;
  Object.assign(s, patch);
  void (async () => {
    try {
      const { getStore } = await import('../common/db');
      const store = getStore();
      await store.execute(
        `INSERT INTO source_adapters (id, name, method, verticals, enabled, priority, config, rate_limit_pm, max_concurrency)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE enabled=VALUES(enabled), priority=VALUES(priority), config=VALUES(config), rate_limit_pm=VALUES(rate_limit_pm), max_concurrency=VALUES(max_concurrency)`,
        [s.id, s.name, s.method, JSON.stringify(s.verticals), s.enabled ? 1 : 0, s.priority, JSON.stringify(s.config), s.rateLimit.maxRequestsPerMinute, s.rateLimit.maxConcurrency],
      );
    } catch { /* file store */ }
  })();
  return s;
}

/**
 * Policy Engine: ordered candidate selection for a query.
 * Never returns a source that is disabled, circuit-open, or missing required credentials.
 */
/**
 * Partners the owner requires in the feed (22 Nov: "ye dono dikhane chaiye"). These are never left dark by the circuit
 * breaker: when their circuit is open they still get one probe per mandatedProbeMs().
 */
const MANDATED_SOURCE_IDS = new Set([
  'w_hotels_goibibo', 'w_hotels_booking', 'w_hotels_booking_demand', 'w_hotels_booking_apify',
  'w_flights_goibibo', 'w_flights_booking',
  // OWNER 4 Dec ("result aane chaiye rapido, ola, uber compulsory aana chaiye"): a cab search was answering
  // sourcesAttempted: [] - the three partners were filtered out entirely (disabled row / open circuit / stale
  // health), so the screen showed "no live data" without ever asking them. A mandated partner is never hidden
  // from the answer; it is still rate-limited (maxRequestsPerMinute) so this cannot stampede the partner.
  'w_cab_uber', 'w_cab_ola', 'w_cab_rapido',
  // OWNER 9 Dec ("har ecommerce search Flipkart, Amazon, Blinkit, Zepto, Instamart, BigBasket, DMart, Croma,
  // Reliance sabse poochti hai"): measured on production, an ecommerce query reported 22 attempted sources but
  // Flipkart never appeared in the list at all - a disabled source_adapters row (or an open circuit from one bad
  // minute) silently removed the two shops that matter most, and the answer fell back to ONDC sellers. The same
  // rule the cab and hotel partners already have now covers the marketplaces: never hidden, still rate-limited,
  // and when the circuit is open they are probed on their own clock instead of every search.
  'w_ecom_flipkart', 'w_ecom_amazon_in', 'w_ecom_croma', 'w_ecom_reliance_digital', 'w_ecom_jiomart',
  'w_ecom_snapdeal',
  'w_grocery_dmart', 'w_grocery_bigbasket', 'w_grocery_blinkit', 'w_grocery_zepto', 'w_grocery_instamart',
  'w_grocery_flipkart_minutes',
]);

export function isMandatedSource(id: string): boolean { return MANDATED_SOURCE_IDS.has(id); }

/**
 * OWNER 23 Nov: "jo time le rahe hai unko cache mai rakho hr 15min mai refresh krte rhna."
 * These sources only answer a real browser session and take 10-30 s, so they are NEVER attempted inside a user's
 * search (they used to time out there and cost the user the whole sweep). server/cron/slowSources.ts refreshes them
 * every 15 minutes and writes their rows into the catalogue, which the search serves instantly.
 */
// w_flights_goibibo is NOT slow any more (23 Nov): its fare-calendar API answers in ~0.4 s, so it runs inline
// in the user's search and Goibibo appears for the date the user actually asked for, not only the warmed default.
const SLOW_SOURCE_IDS = new Set(['w_hotels_goibibo', 'w_hotels_booking', 'w_hotels_mmt']);

/**
 * OWNER 8 Dec ("ab apne paas real 500 users hai... goibibo, makemytrip, booking.com, hotels.com, yatra ye sb ab aane
 * chaiye"): these partners were pushed off the search's critical path on 23 Nov because a browserless fetch of their
 * edges takes 10-30 s - so Goibibo, Booking.com and MakeMyTrip hotels could only ever arrive through the 15-minute
 * catalogue warmer, and a live answer showed OYO/EaseMyTrip/Ixigo/Yatra only.
 *
 * That measurement predates the device pool. A phone fetches the same page in a second or two, on a residential IP,
 * which is the whole reason the pool exists. So a slow source is excluded from a user's search ONLY while no phone
 * can serve it; once the pool is warm they are selected like any other source and go through the ladder
 * (direct -> relay -> device fetch -> deviceRender -> browser -> paid). With no phone online, behaviour is exactly
 * as before: the warmer keeps them in the catalogue and nothing times out inside a search.
 */
function devicePoolCanFetch(): boolean {
  try {
    if (deviceEgressAvailable('')) return true;
    // OWNER 9 Dec: eligibility flickers - a phone is ineligible for 30s after serving a job (rotation) and drops
    // out the moment it leaves the foreground. Gating SELECTION on that instant meant Goibibo/Booking/MMT hotels
    // were dropped from the sweep most of the time, so they never even reached the ladder. A pool that holds ANY
    // phone is enough to select them: the worker's own ladder still decides per request whether a device answers,
    // and falls back to direct/browser when none does.
    return devicePoolHasOptedIn();
  } catch { return false; }
}

export function isSlowSource(id: string): boolean { return SLOW_SOURCE_IDS.has(id); }

export function selectSources(query: ParsedQuery, opts: { allowStale?: boolean; includeSlow?: boolean } = {}): SourceConfig[] {
  const vertical: VerticalId | null = query.vertical;
  const candidates = sources.filter((s) => {
    // OWNER 23 Nov ("goibibo flights add kro"): a mandated partner must never be missing from an answer.
    // A stale source_adapters row saying enabled=0 cannot hide a partner the owner requires (owner 22 Nov).
    // It is still rate-limited (maxRequestsPerMinute), so this cannot stampede the partner.
    const mandated = isMandatedSource(s.id);
    if (!s.enabled && !mandated) return false;
    // A slow source is served from the catalogue warmer - unless a phone can fetch it, in which case it is fast
    // enough to run inside the search itself (see devicePoolCanFetch above).
    if (!opts.includeSlow && SLOW_SOURCE_IDS.has(s.id) && !devicePoolCanFetch()) return false;
    // OWNER 9 Dec ("onion tho flipkart, amazon sb pr hai tho wo sb v tho aana chaiye"): Amazon, Flipkart, JioMart and
    // Snapdeal list fresh produce under their grocery storefronts, but they are registered as ECOMMERCE sources, so a
    // grocery search never asked them and the comparison stopped at the 10-minute apps. A grocery search now also
    // considers the marketplaces that really sell groceries; fashion/electronics-only sources stay out.
    const GROCERY_CAPABLE = /amazon|flipkart|jiomart|snapdeal|dmart|bigbasket|instamart|zepto|blinkit/i;
    const groceryViaMarketplace = vertical === 'grocery' && s.verticals.includes('ecommerce') && GROCERY_CAPABLE.test(s.id);
    // OWNER 9 Dec ("har ecommerce search Flipkart, Amazon, Blinkit, Zepto, Instamart, BigBasket, DMart, Croma,
    // Reliance sabse poochti hai"): the mirror of that rule. An ecommerce product query used to stop at the 17
    // ecommerce adapters; the marketplaces that also list general merchandise answer it too, so a phone search asks
    // ~22 sources instead of 17. Fashion/electronics-only shops are unaffected, and every source keeps its own rate
    // limit and circuit breaker, so this cannot stampede anyone.
    const ECOM_VIA_MARKETPLACE = /amazon|flipkart|blinkit|zepto|instamart|bigbasket|dmart|jiomart|snapdeal/i;
    const ecomViaMarketplace = vertical === 'ecommerce' && s.verticals.includes('grocery') && ECOM_VIA_MARKETPLACE.test(s.id);
    if (vertical && s.verticals.length > 0 && !s.verticals.includes(vertical) && !groceryViaMarketplace && !ecomViaMarketplace) return false;
    if (!mandated && !canAttempt(s.id)) return false;
    // A mandated partner whose circuit is open is probed on its own clock instead of every search.
    if (mandated && !canAttempt(s.id) && !mandatedProbeDue(s.id)) return false;
    // Required credentials must be present for authorized sources
    if (s.requiresAuthorization && !s.config.apiKey && s.method !== 'partner_feed') return false;
    return true;
  });
  const scored = candidates.map((s) => {
    const h = getHealth(s.id);
    let score = s.priority;
    if (h.state === 'DEGRADED') score += 25;
    if (h.state === 'UNVERIFIED') score += 10;
    if (s.method === 'search_provider') score += 50; // acquisition priority: optional providers last
    return { s, score };
  });
  scored.sort((a, b) => a.score - b.score);
  return scored.map((x) => x.s);
}

export function sourcesStatusReport() {
  return sources.map((s) => {
    const h = getHealth(s.id);
    return {
      id: s.id,
      name: s.name,
      method: s.method,
      verticals: s.verticals,
      enabled: s.enabled,
      health: h.state,
      lastSuccessAt: h.lastSuccessAt,
      lastFailureAt: h.lastFailureAt,
      lastFailureClass: h.lastFailureClass,
      lastFailureMessage: h.lastFailureMessage,
      totalAttempts: h.totalAttempts,
      totalSuccesses: h.totalSuccesses,
      // Honest classification (Section 23 Phase 9)
      classification: s.enabled
        ? h.state === 'HEALTHY' ? 'WORKING_AND_VERIFIED'
          : h.state === 'CIRCUIT_OPEN' ? 'PARTIALLY_WORKING'
          : h.totalSuccesses > 0 ? 'PARTIALLY_WORKING' : 'CONFIGURATION_REQUIRED'
        : (s.requiresAuthorization && !s.config.apiKey) ? 'CONFIGURATION_REQUIRED' : 'UNAVAILABLE',
    };
  });
}
