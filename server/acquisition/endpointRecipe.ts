/**
 * Endpoint recipes — the bridge between the stealth browser and curl_cffi.
 *
 * Owner 30 Nov 2026: "playwright stealth se endpoint nikal kr curl_cffi ko de jiss se live
 * milta rahe, data pura real time chahiye."
 *
 * The split is deliberate, because each half is bad at what the other is good at:
 *
 *   harvest (rare, seconds)   a stealth Chromium loads the real page and records the JSON
 *                             endpoints the page itself calls, plus the cookies the edge
 *                             accepted. server/acquisition/harvestEndpoints.py does the work.
 *   replay  (hot, ~300ms)     curl_cffi re-issues those exact endpoint calls with the recipe's
 *                             cookies and headers. No browser, no page render, live data.
 *
 * A recipe is a CACHE of the browser's own credentials, never a bypass: if the edge refuses
 * the browser, the harvest reports `blocked` and nothing is replayed or invented.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pythonBin } from '../common/curlCffiFetch';

const HELPER = (() => {
  const cands: string[] = [];
  try { cands.push(path.join(path.dirname(fileURLToPath(import.meta.url)), 'harvestEndpoints.py')); } catch { /* cjs */ }
  try { cands.push(path.join(__dirname, 'server', 'acquisition', 'harvestEndpoints.py')); } catch { /* esm */ }
  cands.push(path.join(process.cwd(), 'server', 'acquisition', 'harvestEndpoints.py'));
  return cands.find((c) => fs.existsSync(c)) || cands[cands.length - 1];
})();

export interface HarvestedEndpoint {
  url: string;
  method: string;
  status: number;
  contentType: string;
  headers: Record<string, string>;
  postData: string;
  bodyLen: number;
  score: number;
  sample: string;
  keys: string[];
}

export interface EndpointRecipe {
  id: string;
  host: string;
  pageUrl: string;
  capturedAt: number;
  userAgent?: string;
  cookies: Record<string, string>;
  requests: HarvestedEndpoint[];
}

export interface HarvestTarget {
  /** page a human would open for this data */
  url: string;
  /** substrings that mark an endpoint as interesting */
  want: string[];
  /** optional: click into the flow that loads the priced payload (e.g. a show's seat map) */
  click?: { selector: string; maxClicks?: number };
  maxMs?: number;
}

export interface HarvestResult {
  recipe: EndpointRecipe | null;
  blocked: boolean;
  error?: string;
}

function runHarvester(target: HarvestTarget, timeoutMs: number): Promise<any> {
  return new Promise(async (resolve) => {
    let bin: string;
    try { bin = await pythonBin(); } catch { return resolve({ ok: false, error: 'python unavailable' }); }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, [HELPER], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e: any) {
      return resolve({ ok: false, error: String(e?.message || e) });
    }
    let out = '';
    let err = '';
    let done = false;
    const fin = (v: any) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } fin({ ok: false, error: 'harvest timeout' }); }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', (e) => fin({ ok: false, error: e.message }));
    child.on('close', () => {
      try { fin(JSON.parse(out)); } catch { fin({ ok: false, error: `no harvest output${err ? `: ${err.slice(0, 160)}` : ''}` }); }
    });
    try {
      child.stdin?.write(JSON.stringify({
        url: target.url,
        want: target.want,
        maxMs: target.maxMs ?? 25_000,
        ...(target.click ? { click: target.click } : {}),
      }));
      child.stdin?.end();
    } catch (e: any) {
      fin({ ok: false, error: String(e?.message || e) });
    }
  });
}

/** Host of a URL, for the recipe's own bookkeeping. */
function hostOf(u: string): string {
  try { return new URL(u).host; } catch { return ''; }
}

/**
 * Run one harvest. Never throws: a block, a missing Chromium and a timeout are all reported
 * as a typed result so a worker can say honestly what happened.
 */
export async function harvestRecipe(id: string, target: HarvestTarget): Promise<HarvestResult> {
  const raw = await runHarvester(target, Math.max(30_000, (target.maxMs ?? 25_000) + 20_000));
  if (!raw?.ok) {
    return { recipe: null, blocked: !!raw?.blocked, error: String(raw?.error || 'harvest failed') };
  }
  const requests: HarvestedEndpoint[] = Array.isArray(raw.requests) ? raw.requests : [];
  if (!requests.length) {
    return { recipe: null, blocked: false, error: 'page loaded but no JSON endpoint matched' };
  }
  const recipe: EndpointRecipe = {
    id,
    host: hostOf(target.url),
    pageUrl: raw.finalUrl || target.url,
    capturedAt: Date.now(),
    userAgent: raw.userAgent,
    cookies: raw.cookies || {},
    requests,
  };
  persistRecipe(recipe);
  return { recipe, blocked: false };
}

/* ------------------------------------------------------------------ */
/* Recipe cache                                                        */
/* ------------------------------------------------------------------ */

const memory = new Map<string, EndpointRecipe>();
const inflight = new Map<string, Promise<HarvestResult>>();

/** Optional on-disk cache: a restart reuses a fresh recipe instead of paying for a harvest. */
function cacheFile(): string | null {
  const dirs = [path.join(process.cwd(), '.cache')];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      return path.join(dir, 'endpoint-recipes.json');
    } catch { /* not writable (read-only deploy) — memory only */ }
  }
  return null;
}

function persistRecipe(recipe: EndpointRecipe): void {
  const file = cacheFile();
  if (!file) return;
  try {
    const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8') || '{}') : {};
    all[recipe.id] = recipe;
    // 0600: a recipe holds live edge-clearance cookies. Owner-only, never world-readable.
    fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  } catch { /* cache is best-effort */ }
}

function readPersisted(id: string): EndpointRecipe | null {
  const file = cacheFile();
  if (!file) return null;
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8') || '{}');
    return all?.[id] || null;
  } catch {
    return null;
  }
}

/**
 * A recipe younger than `maxAgeMs` is reused. An older one is refreshed in the BACKGROUND
 * and the stale copy is served meanwhile — a harvest takes seconds, and a live price answer
 * must not wait on it. With no recipe at all the caller waits (or gets null and skips).
 */
export async function recipeFor(
  id: string,
  target: HarvestTarget,
  opts: { maxAgeMs?: number; waitMs?: number } = {},
): Promise<HarvestResult> {
  const maxAge = opts.maxAgeMs ?? 30 * 60_000;
  const waitMs = opts.waitMs ?? 4_000;
  const hit = memory.get(id) || readPersisted(id) || undefined;
  if (hit) memory.set(id, hit);
  const fresh = hit && Date.now() - hit.capturedAt < maxAge;

  const refresh = (): Promise<HarvestResult> => {
    const running = inflight.get(id);
    if (running) return running;
    const p = harvestRecipe(id, target).finally(() => { inflight.delete(id); });
    inflight.set(id, p);
    return p;
  };

  if (fresh) {
    if (hit) memory.set(id, hit);
    return { recipe: hit!, blocked: false };
  }
  if (hit) {
    void refresh().then((r) => { if (r.recipe) memory.set(id, r.recipe); }).catch(() => {});
    return { recipe: hit, blocked: false };
  }
  const load = refresh();
  if (waitMs <= 0) return { recipe: null, blocked: false, error: 'no recipe yet' };
  return await Promise.race([
    load,
    new Promise<HarvestResult>((r) => setTimeout(() => r({ recipe: null, blocked: false, error: 'harvest still running' }), waitMs)),
  ]);
}

/**
 * Store a recipe that came from somewhere other than the local stealth browser — today that is a PHONE harvest.
 *
 * OWNER 9 Dec: "worker aisa bna dete ki DataDome/Akamai rok hi naa ske". MEASURED today on this host with the real
 * system Chrome: Booking.com answers the harvest browser with HTTP 202 and MMT with a 200 stub, zero data endpoints
 * captured — the local browser cannot win those two edges (Booking detects the automation channel, MMT/Akamai is at
 * the IP/ASN). A real phone is the one client those edges are built to serve, so the phone does the RARE harvest and
 * hands back the endpoint + headers + cookies; this function banks that recipe so curl_cffi can replay it for every
 * later search without a browser at all.
 */
export function putRecipe(id: string, recipe: EndpointRecipe): void {
  const stamped = { ...recipe, id, capturedAt: recipe.capturedAt || Date.now() };
  memory.set(id, stamped);
  const file = cacheFile();
  if (!file) return;
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8') || '{}');
    all[id] = stamped;
    fs.writeFileSync(file, JSON.stringify(all));
  } catch { /* memory-only is fine; the next search re-harvests */ }
}

/** Read a banked recipe without ever triggering a harvest (used by the phone-harvest wait loop). */
export function getRecipe(id: string): EndpointRecipe | null {
  const hit = memory.get(id) || readPersisted(id) || null;
  if (hit) memory.set(id, hit);
  return hit;
}

/** Drop a recipe (the endpoint moved, or the edge revoked the cookies). */
export function forgetRecipe(id: string): void {
  memory.delete(id);
  const file = cacheFile();
  if (!file) return;
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8') || '{}');
    delete all[id];
    fs.writeFileSync(file, JSON.stringify(all));
  } catch { /* best-effort */ }
}

/**
 * Pick the endpoint in a recipe that best matches `must` (all substrings, case-insensitive)
 * and, when given, `prefer` (scored). Returns null rather than guessing.
 */
export function pickEndpoint(
  recipe: EndpointRecipe,
  must: string[],
  prefer: string[] = [],
): HarvestedEndpoint | null {
  let best: HarvestedEndpoint | null = null;
  let bestScore = -1;
  for (const r of recipe.requests || []) {
    const low = r.url.toLowerCase();
    if (!must.every((m) => low.includes(m.toLowerCase()))) continue;
    const score = (r.score || 0) + prefer.reduce((s, p) => s + (low.includes(p.toLowerCase()) ? 5 : 0), 0);
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return best;
}
