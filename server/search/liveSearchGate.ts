/**
 * LIVE SEARCH GATE (owner 30 Oct)
 *
 * Wraps the user-facing live search in three cheap layers that all protect CPU without
 * slowing a real answer:
 *
 *  1. REPEAT CACHE - the exact same query answered within T1S_LIVE_REPEAT_CACHE_MS
 *     (default 15s) is replayed from memory. This is the case a phone produces constantly:
 *     the app and the web page both fire, a widget retries, a user taps twice. Only
 *     responses that actually carry rows are cached, so a scan that found nothing is
 *     never frozen into the next request.
 *  2. DUPLICATE SUPPRESSION - identical searches in flight share one pipeline through
 *     the load governor, so two clients cost one scan.
 *  3. CANCELLATION - the caller passes an AbortSignal tied to the client socket. When the
 *     user navigates away, that waiter is abandoned immediately; work other waiters still
 *     want keeps running, and a job that nobody wants any more is dropped before it starts.
 *
 * Nothing here changes the response shape: the caller receives the same SearchResponse
 * (or null when the search could not run at all), so web and app rendering are untouched.
 */

import { sameCityTrip } from '../workers/verticals/cab';
import type { SearchInput } from './searchOrchestrator';
import { runSearch } from './searchOrchestrator';
import type { SearchResponse } from '../types';
import { runGated, governorStats, cpuPercent } from '../common/loadGovernor';

interface CachedResponse {
  at: number;
  body: SearchResponse;
}

const repeatCache = new Map<string, CachedResponse>();
/**
 * OWNER 4 Dec ("flutter app and website ko super fast bnao"): a 15s window meant almost every repeat search
 * re-ran the whole sweep, so flights answered in 30-45s again and again. A FINISHED answer is a complete
 * seller set already, so it can be replayed for longer — travel prices do not move within a couple of minutes.
 * Only the truly volatile verticals (grocery/food, minute-level prices and stock) keep the old short window.
 */
const VOLATILE_TTL_MS: Record<string, number> = { grocery: 15_000, food: 20_000 };
const REPEAT_TTL_MS = () => {
  const n = Number(process.env.T1S_LIVE_REPEAT_CACHE_MS);
  return Number.isFinite(n) && n >= 0 ? n : 120_000;
};
/** The cache key starts with the vertical, so the TTL can follow it. */
function ttlFor(key: string): number {
  const configured = Number(process.env.T1S_LIVE_REPEAT_CACHE_MS);
  if (Number.isFinite(configured) && configured >= 0) return configured;
  const vertical = String(key || '').split('|')[0];
  return VOLATILE_TTL_MS[vertical] ?? REPEAT_TTL_MS();
}
const REPEAT_CACHE_MAX = 400;

export function liveInputKey(input: SearchInput): string {
  return [
    String(input.vertical || ''),
    String(input.query || '').trim().toLowerCase(),
    String(input.city || '').trim().toLowerCase(),
    String(input.pincode || ''),
    String(input.locality || '').trim().toLowerCase(),
    input.travelDates?.depart || '',
    input.travelDates?.return || '',
    input.from || '',
    input.to || '',
    input.guests || '',
    typeof input.lat === 'number' ? input.lat.toFixed(4) : '',
    typeof input.lng === 'number' ? input.lng.toFixed(4) : '',
  ].join('|');
}

/**
 * Only a FINISHED answer with rows is worth replaying; an empty scan is never frozen.
 *
 * OWNER 18 Nov ("flight mai 2-3 baar search krne pr results sahi aata hai, kabhi ek baar mai hi aa
 * jata hai"): a still-scanning answer used to be replayable too, so the FIRST poll after a partial
 * answer was served from this cache for the full 15s window - the exact same rows, byte for byte,
 * while the pipeline behind it kept finding more sellers. Every poll in that window therefore grew
 * nothing, the client's chain ended on the frozen partial, and the only way to see the finished set
 * was to press Search again (the press happened to land after the 15s and read the settled cache).
 * That is the whole flake: same search, sometimes one press, sometimes three.
 *
 * A pending answer is work in progress, not an answer, so it is never cached here. The next poll
 * joins the SAME in-flight pipeline (the governor dedupes by key) and gets its newest snapshot -
 * rows grow poll by poll - and once the pipeline settles, its finished answer is cached by the
 * search layer and served to the very next poll without any extra acquisition.
 */
function cacheable(res: SearchResponse | null): boolean {
  if (!res) return false;
  if (!(res.results || []).length) return false;
  if ((res.state as any)?.pendingRefresh === true) return false;
  const served = String((res.state as any)?.servedFrom || '');
  return served !== 'unavailable' && served !== 'validation';
}

function store(key: string, res: SearchResponse): void {
  if (!cacheable(res)) return;
  if (repeatCache.size >= REPEAT_CACHE_MAX) {
    // Drop the oldest third in one pass; cheaper than per-entry bookkeeping.
    const entries = [...repeatCache.entries()].sort((a, b) => a[1].at - b[1].at);
    for (const [k] of entries.slice(0, Math.ceil(entries.length / 3))) repeatCache.delete(k);
  }
  repeatCache.set(key, { at: Date.now(), body: res });
}

/** Store a response for replay (exposed for tests and for future warm seeding). */
export function repeatCacheStore(key: string, res: SearchResponse): void { store(key, res); }

export function repeatCacheLookup(key: string): SearchResponse | null {
  const hit = repeatCache.get(key);
  if (!hit) return null;
  const ttl = ttlFor(key);
  if (ttl <= 0 || Date.now() - hit.at > ttl) { repeatCache.delete(key); return null; }
  return hit.body;
}

export function clearRepeatCache(): void { repeatCache.clear(); }

export interface LiveGateOptions {
  signal?: AbortSignal;
  /** Skip the repeat cache (used by admin/debug callers). */
  bypassRepeatCache?: boolean;
}

/**
 * Run a live search under the governor. Resolves with the SearchResponse, or null when
 * the search could not run (queue full / abandoned) so the caller can fall back to
 * stored rows exactly as it does today.
 */
async function runLiveSearchInner(input: SearchInput, opts: LiveGateOptions = {}): Promise<SearchResponse | null> {
  const key = liveInputKey(input);

  if (!opts.bypassRepeatCache) {
    const hit = repeatCacheLookup(key);
    if (hit) {
      return {
        ...hit,
        state: { ...(hit.state as any), servedFrom: 'cache' },
        // untouched rows + labels; latency is measured by the caller
      } as SearchResponse;
    }
  }

  const outcome = await runGated(key, () => runSearch(input), { signal: opts.signal });
  if (outcome.status !== 'ok') {
    if (process.env.LOG_LEVEL === 'debug') {
      console.error(JSON.stringify({ dbg: 'live-gate', key, status: outcome.status, waitedMs: outcome.waitedMs, cpu: Math.round(cpuPercent()) }));
    }
    return null;
  }
  store(key, outcome.value);
  return outcome.value;
}

export const liveGateStats = () => ({ ...governorStats(), repeatCached: repeatCache.size, repeatTtlMs: REPEAT_TTL_MS() });


/**
 * OWNER 12 Dec ("cab ka result buyhatke.com jaisa"). A ride inside ONE city has no outstation tariff, but Bharat
 * Taxi / Savaari / QuickRide rows are REPLAYED from the catalogue (mined with an intercity route), so they came back
 * for "Vijay Nagar -> Rajwada" at Rs 1,900-5,240 while Ola/Rapido priced the same 5 km ride at Rs 39-194.
 *
 * This is the ONE entry point every live answer passes through (both /search/live and /scrape/live, the press and
 * every poll), so the rule cannot be missed by whichever endpoint or copy of the cab block runs. Dropping the row is
 * the honest answer: those partners publish city-to-city one-way tariffs only, so they have no fare for a local ride.
 */
export async function runLiveSearch(input: SearchInput, opts: LiveGateOptions = {}): Promise<SearchResponse | null> {
  const answer = await runLiveSearchInner(input, opts);
  try {
    if (!answer || String((input as any).vertical || '') !== 'cab') return answer;
    const rows = ((answer as any).results || []) as any[];
    if (!rows.length) return answer;
    const q = String((input as any).query || '');
    const legs = q.split(/\s+to\s+/i);
    const from = String((input as any).from || '').trim() || (legs.length >= 2 ? legs[0] : '');
    const to = String((input as any).to || '').trim() || (legs.length >= 2 ? legs[1] : '');
    if (!sameCityTrip(from, to)) return answer;
    const kept = rows.filter((r: any) => !/bharat\s*taxi|savaari|quickride/i.test(String(r?.seller || r?.vendor || r?.provider || '')));
    if (kept.length === rows.length) return answer;
    return { ...(answer as any), results: kept } as SearchResponse;
  } catch {
    return answer; // the rule must never break an answer
  }
}
