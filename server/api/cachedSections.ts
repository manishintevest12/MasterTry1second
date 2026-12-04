/**
 * 24-hour in-process cache for the home page's curated sections (owner 23 Oct:
 * "home page pr jo data aata hai usko v cache mai 24 hours rkho, quick app,
 * reward section ko v jiss se ye jaldi or fast result dein").
 *
 * Scope: /api/quick-apps, /api/home/showcase, /api/home/hero-banners,
 * /api/home-banners, /api/rewards/top-picks — payloads assembled from MySQL
 * reads + live-catalogue composition that are effectively static for a day.
 * A 24h cache makes every home-screen load a sub-millisecond in-process hit
 * for both web and the Flutter app.
 *
 * Honesty/instant-update rule: admin mutations (banners, top picks, custom
 * quick apps) call purgeSectionCache() so an owner edit is live on the very
 * next request — never hidden behind the 24h TTL. After a Node restart the
 * cache is empty and the first hit recomputes once (normal path).
 */
type Entry = { expiresAt: number; value: unknown };

const CACHE = new Map<string, Entry>();
/** key -> the build already running for that key (see the dedupe note below). */
const INFLIGHT = new Map<string, Promise<unknown>>();
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Serve a section payload from cache; build + cache it on miss. Never throws on its own.
 *
 * OWNER 4 Dec (production 503s): this used to start a fresh build for EVERY caller that
 * arrived on a cold key. The host scales the app to zero after 5 idle minutes, so the
 * first visitors after every restart all landed on an empty cache at once and each one
 * kicked off its own multi-query build on a single event loop - the queue that produced
 * /api/home/showcase answers of 5,834 s and the 503 spike at the edge. Now:
 *   - one build per key, however many requests arrive together (INFLIGHT dedupe);
 *   - if we still hold a stale value, it is served immediately and the rebuild lands in
 *     the background (stale-while-revalidate), so a slow build never becomes a slow page.
 */
export async function cachedSection<T>(key: string, build: () => Promise<T>, ttlMs: number = DEFAULT_TTL_MS): Promise<T> {
  const hit = CACHE.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value as T;

  const running = INFLIGHT.get(key) as Promise<T> | undefined;
  if (running) return running;

  const build$ = (async () => {
    try {
      const value = await build();
      CACHE.set(key, { expiresAt: Date.now() + ttlMs, value });
      return value;
    } finally {
      INFLIGHT.delete(key);
    }
  })();
  INFLIGHT.set(key, build$);

  if (hit) {
    // Stale but usable: answer now, let the rebuild finish behind us.
    build$.catch(() => { /* the stale value already went out; the next request retries */ });
    return hit.value as T;
  }
  return build$;
}

/**
 * Build a section ahead of any request (boot, cron). Fire-and-forget by design: a warm
 * failure must never take the process down, the first real request simply builds it.
 */
export function warmSection<T>(key: string, build: () => Promise<T>, ttlMs: number = DEFAULT_TTL_MS): void {
  void cachedSection(key, build, ttlMs).catch(() => { /* see above */ });
}

/** Invalidate cached sections. No prefix = purge everything (admin edit safety). */
export function purgeSectionCache(prefix?: string): void {
  if (!prefix) { CACHE.clear(); return; }
  for (const k of CACHE.keys()) if (k.startsWith(prefix)) CACHE.delete(k);
}

export function sectionCacheStats(): { keys: number; entries: Array<{ key: string; expiresAt: number }> } {
  return { keys: CACHE.size, entries: [...CACHE.entries()].map(([key, e]) => ({ key, expiresAt: e.expiresAt })) };
}
