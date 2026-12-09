/**
 * LEARNED ENDPOINTS (owner 9 Dec: "ek technolgy bna do ki rung se aane wale ka end point curl ciffi ko
 * mil jaayega, jiss se next time usse easily bina rung ke v hr user ko result milega").
 *
 * The problem this solves: a gated host (Akamai/Cloudflare fronting BookMyShow, PVR INOX, BigBasket,
 * District) refuses our own IP, so the answer arrives only after the rescue ladder walks its rungs -
 * relay, own render, scraperapi, reader. Every user paid that ladder cost, every search, forever,
 * because the recipe that finally worked (which impersonation, which headers, which entry URL) died
 * with the request that discovered it.
 *
 * This module remembers that recipe per host and path, and hands it to curl_cffi as the DEFAULT for
 * the next call. So the rung teaches the direct client once, and every later search walks in with the
 * same fingerprint and headers - no rung, no ladder, no extra seconds.
 *
 * Honest by construction:
 *  - it stores only what a real response already proved (status 200 with a real body),
 *  - it never stores cookies or tokens (those live in the session jar and rotate),
 *  - a recipe that stops working decays: misses outvote it and the host goes back to the ladder.
 */
import { log } from '../common/logger';

export interface LearnedRecipe {
  host: string;
  /** Path prefix the recipe was proved on ("/api/" for PVR, "/listing-svc/" for BigBasket). */
  pathPrefix: string;
  /** curl_cffi impersonation profile that worked (chrome, safari17_0, ...). */
  impersonate: string;
  /** Only the header NAMES+VALUE SHAPE that mattered; volatile ones (cookie, auth) are dropped. */
  headers: Record<string, string>;
  /** Which rung proved it (direct/relay/own/scraperapi/reader) - diagnostics only. */
  via: string;
  wins: number;
  misses: number;
  lastOkAt: string | null;
}

const TTL_MS = 6 * 60 * 60_000;         // a recipe is trusted for 6 hours
const MAX_HEADERS = 12;
const HEADER_VALUE_MAX = 200;
/** Volatile / per-session headers are never persisted: they would poison the next user's call. */
const VOLATILE = /^(cookie|authorization|auth|x-csrf|csrf|set-cookie|x-request-id|x-correlation-id|x-amz-|x-goog-|date|content-length)$/i;

const cache = new Map<string, LearnedRecipe>();
let tableReady: Promise<void> | null = null;

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

function pathKeyOf(url: string): string {
  try {
    const p = new URL(url).pathname || '/';
    // First two segments: "/api/v3/secure/search/milk" -> "/api/v3/"
    const parts = p.split('/').filter(Boolean).slice(0, 2);
    return parts.length ? `/${parts.join('/')}/` : '/';
  } catch { return '/'; }
}

function keyOf(host: string, pathPrefix: string): string {
  return `${host}|${pathPrefix}`;
}

function sanitizeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(headers || {})) {
    if (n >= MAX_HEADERS) break;
    if (!k || VOLATILE.test(k)) continue;
    const val = String(v ?? '').slice(0, HEADER_VALUE_MAX);
    if (!val) continue;
    out[k] = val;
    n += 1;
  }
  return out;
}

async function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      try {
        const { getStore } = await import('../common/db');
        await getStore().execute(
          `CREATE TABLE IF NOT EXISTS learned_endpoints (
             host VARCHAR(190) NOT NULL,
             path_prefix VARCHAR(120) NOT NULL,
             impersonate VARCHAR(40) NULL,
             headers_json TEXT NULL,
             via VARCHAR(20) NULL,
             wins INT NOT NULL DEFAULT 0,
             misses INT NOT NULL DEFAULT 0,
             last_ok_at DATETIME NULL,
             updated_at DATETIME NULL,
             PRIMARY KEY (host, path_prefix)
           )`,
        );
      } catch { /* table is an optimisation; the in-memory map still works */ }
    })();
  }
  return tableReady;
}

/** The recipe to try FIRST for this URL, or null when the host has not taught us anything yet. */
export function learnedRecipeFor(url: string): LearnedRecipe | null {
  const host = hostOf(url);
  if (!host) return null;
  const key = keyOf(host, pathKeyOf(url));
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.misses >= 3) return null;                       // it stopped working - back to the ladder
  if (hit.lastOkAt && Date.now() - Date.parse(hit.lastOkAt) > TTL_MS) return null;
  return hit;
}

/** Merge a learned recipe into cffiFetch options without overriding what the caller chose. */
export function applyLearnedRecipe<T extends { impersonate?: string; headers?: Record<string, string> }>(
  url: string,
  opts: T,
): T {
  const recipe = learnedRecipeFor(url);
  if (!recipe) return opts;
  const mergedHeaders = { ...recipe.headers, ...(opts.headers || {}) };
  return {
    ...opts,
    impersonate: opts.impersonate || recipe.impersonate || undefined,
    headers: Object.keys(mergedHeaders).length ? mergedHeaders : opts.headers,
  } as T;
}

/**
 * Record that this URL answered for real. Called by cffiFetch (direct or a rotated proxy) and by
 * rescueFetch (a rung), so a rung's success immediately becomes the direct client's default.
 */
export async function rememberLearnedRecipe(
  url: string,
  info: { impersonate?: string; headers?: Record<string, string>; via?: string },
): Promise<void> {
  const host = hostOf(url);
  if (!host) return;
  const pathPrefix = pathKeyOf(url);
  const key = keyOf(host, pathPrefix);
  const headers = sanitizeHeaders(info.headers);
  const prev = cache.get(key);
  const next: LearnedRecipe = {
    host,
    pathPrefix,
    impersonate: String(info.impersonate || prev?.impersonate || 'chrome').slice(0, 40),
    headers: Object.keys(headers).length ? headers : (prev?.headers || {}),
    via: String(info.via || prev?.via || 'direct').slice(0, 20),
    wins: (prev?.wins || 0) + 1,
    misses: 0,
    lastOkAt: new Date().toISOString(),
  };
  cache.set(key, next);
  try {
    await ensureTable();
    const { getStore } = await import('../common/db');
    await getStore().execute(
      `INSERT INTO learned_endpoints (host, path_prefix, impersonate, headers_json, via, wins, misses, last_ok_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 0, NOW(), NOW())
       ON DUPLICATE KEY UPDATE impersonate = VALUES(impersonate), headers_json = VALUES(headers_json),
         via = VALUES(via), wins = wins + 1, misses = 0, last_ok_at = NOW(), updated_at = NOW()`,
      [next.host, next.pathPrefix, next.impersonate, JSON.stringify(next.headers), next.via],
    );
  } catch { /* memory copy already serves the next call */ }
  if (info.via && info.via !== 'direct') {
    log.info('Learned', 'Rung recipe handed to curl_cffi', { host: next.host, path: pathPrefix, via: next.via, headers: Object.keys(next.headers).length });
  }
}

/** The recipe was tried direct and still gated: count a miss so a dead recipe stops being trusted. */
export function noteLearnedMiss(url: string): void {
  const host = hostOf(url);
  if (!host) return;
  const key = keyOf(host, pathKeyOf(url));
  const hit = cache.get(key);
  if (!hit) return;
  hit.misses += 1;
  cache.set(key, hit);
  void (async () => {
    try {
      await ensureTable();
      const { getStore } = await import('../common/db');
      await getStore().execute(
        'UPDATE learned_endpoints SET misses = misses + 1, updated_at = NOW() WHERE host = ? AND path_prefix = ?',
        [hit.host, hit.pathPrefix],
      );
    } catch { /* ignore */ }
  })();
}

/** Warm the in-memory map from the table at boot so the first user after a restart also skips the ladder. */
export async function loadLearnedRecipes(): Promise<number> {
  try {
    await ensureTable();
    const { getStore } = await import('../common/db');
    const rows: any[] = await getStore().query(
      `SELECT host, path_prefix, impersonate, headers_json, via, wins, misses, last_ok_at
       FROM learned_endpoints WHERE misses < 3 AND (last_ok_at IS NULL OR last_ok_at > DATE_SUB(NOW(), INTERVAL 6 HOUR))`,
    );
    for (const r of rows || []) {
      let headers: Record<string, string> = {};
      try { headers = JSON.parse(String(r.headers_json || '{}')); } catch { /* ignore */ }
      cache.set(keyOf(String(r.host), String(r.path_prefix)), {
        host: String(r.host),
        pathPrefix: String(r.path_prefix),
        impersonate: String(r.impersonate || 'chrome'),
        headers,
        via: String(r.via || 'direct'),
        wins: Number(r.wins) || 0,
        misses: Number(r.misses) || 0,
        lastOkAt: r.last_ok_at ? new Date(r.last_ok_at).toISOString() : null,
      });
    }
    if (cache.size) log.info('Learned', 'Learned endpoints warmed', { recipes: cache.size });
    return cache.size;
  } catch { return 0; }
}

export function resetLearnedForTests(): void { cache.clear(); }
export function learnedCount(): number { return cache.size; }
