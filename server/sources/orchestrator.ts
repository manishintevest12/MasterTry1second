/**
 * AcquisitionOrchestrator (Sections 4–5): parallel independent acquisition with
 * per-source isolation, bounded concurrency, progressive results and honest fallback.
 * A slow or failing source never blocks results from another (bulkheads + timeouts).
 */
import type { AdapterResult, ParsedQuery, SourceConfig, VerticalId } from '../types';
import { selectSources } from './registry';
import { recordAttempt, recordFailure, recordSuccess } from './health';
import { log } from '../common/logger';
import type { SourceAdapter } from './contract';
import { HttpAcquisitionAdapter } from './adapters/httpAcquisitionAdapter';
import { StructuredDataAdapter } from './adapters/structuredDataAdapter';
import { AffiliateFeedAdapter, OfficialAPIAdapter, PartnerFeedAdapter, SearchProviderAdapter } from './adapters/feedAndApiAdapters';

import { BrowserRenderAdapter } from './adapters/browserRenderAdapter';
import { VerticalWorkerAdapter, workerTaskIndex } from '../workers/verticalWorker';
import '../workers/verticals';

const ADAPTERS: Record<string, SourceAdapter> = {
  browser_render: new BrowserRenderAdapter(),
  direct_http: new HttpAcquisitionAdapter(),
  structured_data: new StructuredDataAdapter(),
  affiliate_feed: new AffiliateFeedAdapter(),
  partner_feed: new PartnerFeedAdapter(),
  official_api: new OfficialAPIAdapter(),
  search_provider: new SearchProviderAdapter(),
};

const WORKER_ADAPTER = new VerticalWorkerAdapter(workerTaskIndex() as any);

export function getAdapter(source: SourceConfig): SourceAdapter {
  // Worker-backed sources (one worker per vertical) take precedence over generic adapters.
  if (workerTaskIndex().has(source.id)) return WORKER_ADAPTER;
  return ADAPTERS[source.method];
}

export interface AcquisitionOutcome {
  results: AdapterResult[];
  attempted: string[];
  succeeded: string[];
  failed: Array<{ sourceId: string; failureClass: any; error: string }>;
}

/**
 * Runs acquisition across selected sources in parallel (each with its own timeout).
 * Returns as soon as all bounded-parallel promises settle — no source waits on another.
 */
/**
 * onPartial (owner 22 Oct, '2-3s results on the app for ANY vertical'): invoked
 * every time a source settles, with a snapshot of everything collected so far.
 * The search layer uses it to finalize an honest FIRST-PAINT response while
 * slow sources keep acquiring in the background (the full pipeline still runs
 * to completion and caches the complete result).
 */
/**
 * OWNER 3 Nov, third time of asking: "hotels, flight mai kuch website ka hi price aata hai sb ka ni
 * aata". Measured on production (flights IDR-DEL 20 Nov): of the sources that were cut, cleartrip
 * TIMEOUT at its 20s ceiling, starair at 30s, srilankan at 40s, and expedia/qatar/emirates/cathay
 * were DEADLINE_CUT at the shared wall - they were still fetching when the budget ran out. None of
 * them was blocked, they were merely slow, so their prices never reached the feed. Every one of those
 * sources starts simultaneously (Promise.allSettled above), which means a slow source cannot be
 * "behind" another: it simply has not answered yet when the wall arrives.
 *
 * Fix: after the main pass, give the slow/timed-out sources ONE short second chance in parallel,
 * inside whatever budget still exists, so a source that needs 8s instead of 6s still contributes.
 * Bounded on purpose (max 6 sources, per-retry cap, never past the wall) so this can never turn a
 * 6-seller answer into a 55s gateway timeout.
 */
export function pickSlowRetries(
  failed: Array<{ sourceId: string; failureClass: string }>,
  sources: Array<{ id: string }>,
  opts: { deadlineAt?: number; now?: number; maxSources?: number; perRetryMs?: number; reserveMs?: number },
): Array<{ sourceId: string; budgetMs: number }> {
  const now = opts.now ?? Date.now();
  const remaining = opts.deadlineAt ? opts.deadlineAt - now : Infinity;
  if (Number.isFinite(remaining) && remaining <= (opts.reserveMs ?? 3000) + 2000) return [];
  const perRetryMs = Math.min(opts.perRetryMs ?? 7000, Number.isFinite(remaining) ? remaining - (opts.reserveMs ?? 3000) : (opts.perRetryMs ?? 7000));
  if (perRetryMs < 2500) return [];
  const known = new Set(sources.map((s) => s.id));
  const slow = new Set(['TIMEOUT', 'DEADLINE_CUT']);
  const seen = new Set<string>();
  const out: Array<{ sourceId: string; budgetMs: number }> = [];
  for (const f of failed) {
    if (!slow.has(String(f.failureClass))) continue;
    if (!known.has(f.sourceId) || seen.has(f.sourceId)) continue;
    seen.add(f.sourceId);
    out.push({ sourceId: f.sourceId, budgetMs: perRetryMs });
    if (out.length >= (opts.maxSources ?? 6)) break;
  }
  return out;
}

/**
 * LATE ARRIVALS (owner 8 Dec, agreed plan (b): "deadline-cut sources ko first paint ke baad background me
 * complete karke cache karo taaki Agoda/Expedia/redbus agle poll pe aa jayein").
 *
 * A source cut at the shared wall is not a dead source - its adapter keeps fetching and typically answers
 * seconds later. Those rows were simply thrown away, which is exactly why a live sweep showed hotels 107 with
 * Ixigo/OYO/EMT/Airbnb but Agoda and Expedia missing (they had returned 78 and 48 in an earlier run), and why
 * redbus and BankBazaar/Paisabazaar vanished from bus and loans. The user saw the list shrink and called it a
 * data problem; it was a discard problem.
 *
 * A cut source's eventual result is now parked per search (vertical + query + city + pincode + dates) for
 * LATE_TTL_MS and merged into the NEXT run of the same search. A live result in that run replaces the parked
 * one for the same source, so nothing is ever duplicated or frozen: parked rows only fill the gap while the
 * source is still fetching.
 */
const lateArrivals = new Map<string, { at: number; results: AdapterResult[] }>();
const LATE_TTL_MS = 10 * 60_000;
const LATE_MAX_SEARCHES = 200;

function lateKeyOf(query: ParsedQuery): string {
  const loc = query.location || {};
  return [
    String(query.vertical || ''),
    String(query.rawQuery || '').trim().toLowerCase(),
    String(loc.city || '').trim().toLowerCase(),
    String(loc.pincode || ''),
    String(query.travelDates?.depart || ''),
    String(query.travelDates?.return || ''),
  ].join('|');
}

function parkLateResult(key: string, result: AdapterResult): void {
  const now = Date.now();
  const cur = lateArrivals.get(key);
  const results = (cur && now - cur.at < LATE_TTL_MS ? cur.results : []).filter((r) => r.sourceId !== result.sourceId);
  results.push(result);
  if (lateArrivals.size > LATE_MAX_SEARCHES) lateArrivals.clear();
  lateArrivals.set(key, { at: now, results });
}

function takeLateResults(key: string): AdapterResult[] {
  const hit = lateArrivals.get(key);
  if (!hit) return [];
  if (Date.now() - hit.at >= LATE_TTL_MS) { lateArrivals.delete(key); return []; }
  return hit.results;
}

/** Test seam: lets the suite prove the merge without waiting on a real adapter. */
export function __parkLateResultForTest(key: string, result: AdapterResult): void { parkLateResult(key, result); }
export function __lateKeyForTest(query: ParsedQuery): string { return lateKeyOf(query); }
export function __clearLateForTest(): void { lateArrivals.clear(); }

/** A live result replaces the parked twin for the same source, so a seeded answer never lists a source twice. */
export function mergeSourceResult(outcome: AcquisitionOutcome, result: AdapterResult): void {
  const at = outcome.results.findIndex((x) => x.sourceId === result.sourceId);
  if (at >= 0) outcome.results[at] = result; else outcome.results.push(result);
  if (!outcome.succeeded.includes(result.sourceId)) outcome.succeeded.push(result.sourceId);
}

/** Test seam for the late-arrival store: read it back without running a single adapter. */
export function __takeLateForTest(key: string): AdapterResult[] { return takeLateResults(key); }

export async function acquireParallel(query: ParsedQuery, opts: { maxSources?: number; deadlineAt?: number; onPartial?: (snapshot: AcquisitionOutcome) => void } = {}): Promise<AcquisitionOutcome> {
  const sources = selectSources(query).slice(0, opts.maxSources ?? 6);
  const outcome: AcquisitionOutcome = { results: [], attempted: sources.map((s) => s.id), succeeded: [], failed: [] };

  // Rows a cut source finished delivering after the previous answer went out. They are seeded here so the next
  // poll already carries Agoda/Expedia/redbus instead of waiting for them to be fetched all over again.
  const searchKey = lateKeyOf(query);
  const selected = new Set(sources.map((x) => x.id));
  for (const parked of takeLateResults(searchKey)) {
    if (!selected.has(parked.sourceId)) continue;
    outcome.results.push(parked);
    outcome.succeeded.push(parked.sourceId);
  }

  if (sources.length === 0) {
    log.info('Orchestrator', 'No eligible enabled sources — returning honest unavailable state');
    return outcome;
  }

  type TaskOutcome =
    | { kind: 'ok'; result: AdapterResult }
    | { kind: 'fail'; sourceId: string; failureClass: any; error: string };

  const runSource = async (source: SourceConfig): Promise<TaskOutcome> => {
    const adapter = getAdapter(source);
    recordAttempt(source.id, 0);
    try {
      const result = await adapter.search({ query, source });
      if (result.success && result.rawItems.length > 0) {
        recordSuccess(source.id, result.latencyMs);
        return { kind: 'ok', result };
      }
      const failureClass = result.failureClass || 'EMPTY_RESPONSE';

      // Section 5.2 fallback: plain cURL often receives a JS-rendered shell with
      // no usable data. Retry ONCE with the headless-browser adapter (only for
      // direct_http sources, only if it returned a URL to render). Capability-
      // honest: without Playwright installed the retry reports
      // CONFIGURATION_REQUIRED and fails cleanly.
      if (source.method === 'direct_http' && !workerTaskIndex().has(source.id) && result.httpStatus && result.httpStatus < 500) {
        const target = String(source.config?.url || source.config?.baseUrl || '');
        if (/^https:\/\//i.test(target)) {
          const browserSource: SourceConfig = {
            ...source,
            id: `${source.id}#browser`,
            method: 'browser_render',
            config: { ...source.config, url: target },
          };
          recordAttempt(browserSource.id, 0);
          try {
            const browserResult = await ADAPTERS.browser_render.search({ query, source: browserSource });
            if (browserResult.success && browserResult.rawItems.length > 0) {
              recordSuccess(browserSource.id, browserResult.latencyMs);
              return { kind: 'ok', result: browserResult };
            }
            recordFailure(browserSource.id, browserResult.failureClass || 'EMPTY_RESPONSE',
              browserResult.error || 'Browser fallback found no usable data');
          } catch (e: any) {
            recordFailure(browserSource.id, 'UNKNOWN', String(e).slice(0, 120));
          }
        }
      }

      recordFailure(source.id, failureClass, result.error || 'No items');
      return { kind: 'fail', sourceId: source.id, failureClass, error: result.error || 'No items' };
    } catch (e: any) {
      recordFailure(source.id, 'UNKNOWN', String(e).slice(0, 150));
      return { kind: 'fail', sourceId: source.id, failureClass: 'UNKNOWN', error: String(e?.message || e).slice(0, 200) };
    }
  };



  // TOTAL SEARCH DEADLINE (owner self-healing rule, 21 Oct): shared hosting's proxy
  // cuts the connection at ~55s. The search must return honest partial results
  // BEFORE that wall — a source that has not answered by the deadline is cut and
  // reported as DEADLINE_CUT (its own adapter budget still ends the background
  // fetch shortly after). No 504s, no gateway wedge: the user always gets a response.
  const runWithDeadline = async (source: SourceConfig): Promise<TaskOutcome> => {
    const remaining = opts.deadlineAt ? opts.deadlineAt - Date.now() : Infinity;
    if (remaining <= 0) {
      recordFailure(source.id, 'DEADLINE_CUT', 'Total search deadline reached before this source started');
      return { kind: 'fail', sourceId: source.id, failureClass: 'DEADLINE_CUT', error: 'Total search deadline reached' };
    }
    // No deadlineAt means a background pass (catalogue refresh) with no wall
    // clock. setTimeout(Infinity) clamps to 1ms in Node, which used to cut
    // every refresh source DEADLINE_CUT at 1ms (prod TimeoutOverflowWarning) —
    // so the watchdog is only armed for finite budgets.
    if (!Number.isFinite(remaining)) return runSource(source);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watchdog = new Promise<TaskOutcome>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'fail', sourceId: source.id, failureClass: 'DEADLINE_CUT', error: `Cut at total deadline (+${Math.round(remaining / 1000)}s budget)` }), remaining);
    });
    try {
      const task = runSource(source);
      // OWNER 8 Dec: the losing side of this race used to be abandoned. It is the source that was only slow, so
      // its answer is kept for the next run of this same search instead of being thrown away.
      void task.then((r) => {
        if (r.kind === 'ok') parkLateResult(searchKey, r.result);
      }).catch(() => { /* a cut source that also fails stays a failure; nothing to park */ });
      return await Promise.race([task, watchdog]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const settled = await Promise.allSettled(sources.map((source) =>
    runWithDeadline(source).then((r) => {
      // Aggregate incrementally so a first-paint snapshot can be taken mid-flight.
      if (r.kind === 'ok') {
        mergeSourceResult(outcome, r.result);
      } else {
        outcome.failed.push({ sourceId: r.sourceId, failureClass: r.failureClass, error: r.error });
      }
      opts.onPartial?.({
        results: [...outcome.results],
        attempted: outcome.attempted,
        succeeded: [...outcome.succeeded],
        failed: [...outcome.failed],
      });
      return r;
    }),
  ));
  void settled;

  // Second chance for sources that were merely slow (see pickSlowRetries): one short parallel retry
  // for TIMEOUT / DEADLINE_CUT sources, inside the remaining budget only.
  // OWNER 4 Dec ("super fast mtlb 3s ke andar result"): this second-chance pass gave every slow source another
  // 7s AFTER the deadline had already passed, so flights (37 sources, most cut at the deadline) took 27s even
  // though the answer had landed at 2s. The retry now only runs with budget left and never exceeds it.
  const retryBudget = opts.deadlineAt ? opts.deadlineAt - Date.now() : Infinity;
  const retries = retryBudget > 600 ? pickSlowRetries(
    outcome.failed.map((f) => ({ sourceId: f.sourceId, failureClass: String(f.failureClass) })),
    sources.map((x) => ({ id: x.id })),
    { deadlineAt: opts.deadlineAt, maxSources: 6, perRetryMs: Math.min(7000, Math.max(600, retryBudget)) },
  ) : [];
  if (retries.length) {
    const byId = new Map(sources.map((x) => [x.id, x]));
    await Promise.allSettled(retries.map(async ({ sourceId, budgetMs }) => {
      const original = byId.get(sourceId);
      if (!original) return;
      const short = { ...original, timeoutMs: Math.min(budgetMs, (original as any).timeoutMs ?? budgetMs) } as SourceConfig;
      const r = await runSource(short).catch((e: any) => ({ kind: 'fail' as const, sourceId, failureClass: 'UNKNOWN', error: String(e?.message || e).slice(0, 120) }));
      if (r.kind === 'ok') {
        outcome.results.push(r.result);
        outcome.succeeded.push(r.result.sourceId);
        outcome.failed = outcome.failed.filter((f) => f.sourceId !== sourceId);
        recordSuccess(sourceId, r.result.latencyMs);
      }
    }));
    opts.onPartial?.({
      results: [...outcome.results],
      attempted: outcome.attempted,
      succeeded: [...outcome.succeeded],
      failed: [...outcome.failed],
    });
  }
  return outcome;
}

/** Health check sweep used by the admin panel and the background worker. */
export async function checkSourceHealth(source: SourceConfig): Promise<boolean> {
  const adapter = getAdapter(source);
  try {
    const r = await adapter.healthCheck(source);
    if (r.healthy) recordSuccess(source.id, r.latencyMs);
    else recordFailure(source.id, r.failureClass || 'UNKNOWN', 'health check failed');
    return r.healthy;
  } catch {
    recordFailure(source.id, 'UNKNOWN', 'health check threw');
    return false;
  }
}
