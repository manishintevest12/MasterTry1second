/**
 * Background workers (Sections 7.2, 14, 21): incremental refresh + retry queue + health sweep.
 * Single-process interval workers — sized for KVM4 (bounded batches, never a refresh storm).
 */
import type { NormalizedOffer, ParsedQuery } from '../types';
import { settings } from '../common/settings';
import { log } from '../common/logger';
import { withLock } from '../common/cache';
import { getStore } from '../common/db';
import { refreshCandidates, updateVolatileFields, recordPriceSnapshot } from '../catalogue/catalogueService';
import { getSources, getSources as srcs } from '../sources/registry';
import { acquireParallel } from '../sources/orchestrator';
import { understandQuery } from '../query/queryUnderstanding';
import { dedupeOffers, normalizeOffer } from '../pipeline/normalization';
import { validateOffer } from '../pipeline/validation';
import { computeEffectivePrice } from '../pipeline/pricing';
import { computeFreshness, isServable } from '../pipeline/freshness';

let timers: NodeJS.Timeout[] = [];
let running = false;

export function startWorkers() {
  if (running) return;
  running = true;

  // SOURCE RECOVERY SCANNER (owner 24 Oct "kabhi band na ho" rule): every 10 min,
  // probe sources that look down (circuit-open past cooldown, degraded with a
  // gating failure, never-verified, quietly stale). The moment an upstream
  // starts serving data again the source is auto-activated: ladder reset,
  // recovery logged + persisted, vertical re-warmed — no user search needed.
  try {
    const mod = require('../sources/recoveryScanner') as { startRecoveryScanner: () => void };
    mod.startRecoveryScanner();
  } catch (e: any) {
    log.warn('Worker', 'Recovery scanner failed to arm', { error: String(e?.message || e).slice(0, 120) });
  }

  // Keep-warm (13 Oct, cadence 8 Dec): every 10 min re-warm ALL vertical default queries so a
  // page open never lands on a cold cache (instant results on every vertical's first paint).
  // OWNER 8 Dec: "after 10min ye background mai khud search kr ke rk le" - the cycle is now 10
  // minutes (KEEPWARM_INTERVAL_MIN), and each warm waits out the full 30 s grocery sweep.
  const keepWarmTimer = setInterval(() => {
    void withLock('keep-warm', async () => {
      try {
        const { keepWarmDefaults, keepWarmDestinations, keepWarmFlightDates } = await import('../cron/warm');
        await keepWarmDefaults();
        await keepWarmDestinations(); // Famous Destinations: rotate 2 entries/cycle
        await keepWarmFlightDates(); // dated flight grid: route x next 7 days, a few pairs per cycle (owner 8 Dec)
      } catch (e: any) {
        log.warn('Worker', 'Keep-warm pass failed (will retry next tick)', { error: String(e?.message || e).slice(0, 120) });
      }
    }).catch(() => undefined);
  }, Math.max(1, Number(process.env.KEEPWARM_INTERVAL_MIN) || 10) * 60_000);
  if (keepWarmTimer.unref) keepWarmTimer.unref();
  timers.push(keepWarmTimer);

  // SLOW-SOURCE CACHE (owner 23 Nov): Goibibo + Booking.com only answer a real browser session (10-30 s), so they are
  // fetched HERE on a 15-minute clock and written to the catalogue, never inside a user's search. Their rows then
  // appear instantly in results and age out honestly if a cycle fails.
  const slowTimer = setInterval(() => {
    void withLock('slow-sources', async () => {
      try {
        const { refreshSlowSourcesOnce } = await import('../cron/slowSources');
        const r = await refreshSlowSourcesOnce();
        log.info('Worker', 'Slow-source cache refreshed', { sources: r.sources, rows: r.rows, failed: r.failed.slice(0, 4) });
      } catch (e: any) {
        log.warn('Worker', 'Slow-source cache pass failed (retries next tick)', { error: String(e?.message || e).slice(0, 140) });
      }
    }).catch(() => undefined);
  }, 15 * 60_000);
  if (slowTimer.unref) slowTimer.unref();
  timers.push(slowTimer);
  // One pass shortly after boot so a restart does not leave the partners empty for a full cycle.
  const slowBoot = setTimeout(() => {
    void withLock('slow-sources', async () => {
      try {
        const { refreshSlowSourcesOnce } = await import('../cron/slowSources');
        await refreshSlowSourcesOnce();
      } catch { /* first tick retries */ }
    }).catch(() => undefined);
  }, 90_000);
  if (slowBoot.unref) slowBoot.unref();
  timers.push(slowBoot);

  // Price alerts (14 Oct): every 30 min re-search each active alert's product and e-mail the user
  // once when a VERIFIED same-product price is at/below their target. No live price = no e-mail.
  const alertTimer = setInterval(() => {
    void withLock('price-alerts', async () => {
      try {
        const { checkAlertsOnce } = await import('../lens/priceAlerts');
        const { runSearchPolled: runSearch } = await import('../search/searchOrchestrator');
        const { isSameProduct } = await import('../lens/sameProduct');
        const { createMaskingPointer } = await import('../affiliate/deeplink');
        const { settings } = await import('../common/settings');
        const r = await checkAlertsOnce(async (query) => {
          const resp: any = await runSearch({ query, vertical: 'ecommerce' } as any);
          const best = (resp.results || [])
            .map((o: any) => ({ o, price: Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? 0) || 0 }))
            .filter((x: any) => x.price > 0 && isSameProduct(query, String(x.o.title || '')))
            .sort((a: any, b: any) => a.price - b.price)[0];
          if (!best) return null;
          return {
            price: best.price,
            seller: String(best.o.seller || best.o.vendor || 'a seller'),
            url: best.o.sellerUrl ? createMaskingPointer(best.o.sellerUrl, { offerId: String(best.o.id || '') }) : (settings.appUrl || 'https://www.try1second.com'),
          };
        }, settings.appUrl || 'https://www.try1second.com');
        if (r.checked) log.info('Worker', `Price alerts: ${r.checked} checked, ${r.notified} e-mailed`);
      } catch (e: any) {
        log.warn('Worker', 'Price-alert pass failed (will retry)', { error: String(e?.message || e).slice(0, 120) });
      }
    }).catch(() => undefined);
  }, 30 * 60_000);
  if (alertTimer.unref) alertTimer.unref();
  timers.push(alertTimer);

  // Incremental refresh worker (demand-independent, popularity via ORDER BY fetched_at)
  const refreshTimer = setInterval(async () => {
    // Distributed lock prevents duplicate refresh when multiple processes run (KVM4)
    await withLock('refresh-worker', async () => {
      try {
        const candidates = await refreshCandidates({ limit: settings.worker.maxRefreshBatch, minAgeSec: 1800 });
        if (candidates.length === 0) return;
        log.info('Worker', `Refreshing ${candidates.length} catalogue offers (volatile fields only)`);

        // Group by vertical and refresh the most-stale slice through the real pipeline
        const byVertical = new Map<string, typeof candidates>();
        for (const c of candidates) {
          if (!byVertical.has(c.vertical)) byVertical.set(c.vertical, []);
          byVertical.get(c.vertical)!.push(c);
        }
        for (const [vertical, rows] of byVertical) {
          const example = rows[0];
          const parsed: ParsedQuery = understandQuery(example.title, {});
          parsed.vertical = vertical as any;
          const sources = getSources().filter((s) => s.enabled && (s.verticals.length === 0 || s.verticals.includes(vertical as any)));
          if (sources.length === 0) continue;
          const outcome = await acquireParallel(parsed, { maxSources: 3 });
          for (const result of outcome.results) {
            const source = srcs().find((s) => s.id === result.sourceId);
            if (!source) continue;
            const offers = dedupeOffers(result.rawItems.map((raw) => normalizeOffer(raw, source, vertical as any)));
            for (const offer of offers) {
              // Validate + compute prices exactly like the live pipeline (Section 24 rules)
              const breakdown = computeEffectivePrice(offer.prices.fees, offer.prices.currency, {});
              offer.prices.mandatoryTotal = breakdown.mandatoryTotal;
              offer.prices.effectivePrice = breakdown.effectivePrice;
              const validation = validateOffer(offer, parsed);
              offer.validationStatus = validation.status;
              offer.confidence = validation.confidence;
              if (validation.status === 'INVALID') continue;
              offer.freshnessStatus = computeFreshness(offer, { fetchedAt: offer.provenance.fetchedAt }, source.freshnessPolicy, true, validation.status === 'VALID');
              if (!isServable(offer.freshnessStatus)) continue;

              // Refresh rewrites ONLY volatile fields of the matching stored row (Section 7.1)
              const stored = rows.find((r) => r.title && offer.title && r.title.toLowerCase().includes(offer.title.toLowerCase().slice(0, 30)));
              if (stored) {
                await updateVolatileFields(stored.id, {
                  mandatoryTotal: offer.prices.mandatoryTotal,
                  effectivePrice: offer.prices.effectivePrice,
                  availability: offer.availability,
                  freshnessStatus: offer.freshnessStatus,
                  validatedAt: new Date().toISOString(),
                });
                await recordPriceSnapshot(offer as NormalizedOffer, stored.id);
              }
            }
          }
        }
      } catch (e: any) {
        log.error('Worker', 'Refresh cycle failed (old data preserved, not relabeled)', { error: String(e).slice(0, 150) });
      }
    });
  }, settings.worker.refreshIntervalSec * 1000);

  // Dead-letter / retry queue drainer
  const retryTimer = setInterval(async () => {
    try {
      const store = getStore();
      const dead = await store.query<any>(
        `SELECT id FROM source_jobs WHERE status = 'failed' AND attempts < 3 ORDER BY created_at ASC LIMIT 10`,
      );
      for (const job of dead) {
        await store.execute('UPDATE source_jobs SET status = ? WHERE id = ?', ['queued', job.id]);
      }
      if (dead.length > 0) log.info('Worker', `Requeued ${dead.length} recoverable source jobs`);
    } catch { /* best-effort */ }
  }, 60_000);

  refreshTimer.unref?.();
  retryTimer.unref?.();
  timers.push(refreshTimer, retryTimer); // keep keepWarmTimer in the list too
  log.info('Worker', `Background workers started (refresh every ${settings.worker.refreshIntervalSec}s)`);
}

export function stopWorkers() {
  timers.forEach((t) => clearInterval(t));
  timers = [];
  running = false;
}
