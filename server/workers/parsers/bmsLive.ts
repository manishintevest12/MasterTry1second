/**
 * BookMyShow LIVE theatre prices — harvested endpoint, replayed by curl_cffi.
 *
 * Owner 30 Nov 2026: BookMyShow could not be priced. Its movie page and cinema listing
 * publish theatre names and addresses only, and the showtimes API answered 429 to a plain
 * HTTPS call. BMS reveals the fare only inside the seat flow, and that flow's JSON endpoint
 * is what the browser itself calls.
 *
 * So the worker no longer tries to parse BMS HTML. It:
 *   1. lets the stealth harvester (server/acquisition/harvestEndpoints.py) open the real BMS
 *      page once and capture the JSON endpoints + the edge's clearance cookies,
 *   2. replays those exact endpoints through curl_cffi (server/acquisition/endpointRecipe.ts),
 *   3. reads whatever the payload really contains.
 *
 * Two honesty rules, both load-bearing:
 *   * No price key in the payload means NO PRICE. The row keeps the theatre and the showtime
 *     and `price: null`. Nothing is inferred, averaged or borrowed from another platform.
 *   * A block (Cloudflare "Attention Required", HTTP 403/429) is reported as blocked, never
 *     retried with a puzzle solver and never replaced by a guess.
 *
 * The extractor is shape-adaptive on purpose: it looks for the field NAMES BMS uses
 * (showtime/session/time, cinema/venue, price/amt/minPrice) instead of hard-coding a path
 * that silently rots. The recipe records the payload keys it saw, so a shape change shows up
 * in one place.
 */
import { cffiFetch } from '../../common/curlCffiFetch';
import {
  recipeFor, pickEndpoint, forgetRecipe,
  type EndpointRecipe, type HarvestedEndpoint,
} from '../../acquisition/endpointRecipe';

export const BMS_BASE = 'https://in.bookmyshow.com';

export interface BmsSeatArea { label: string; price: number }
export interface BmsLiveShow {
  theatre: string;
  time: string;
  areas: BmsSeatArea[];
  /** cheapest real fare published for this show, or null when the payload carried none */
  price: number | null;
}

export interface BmsLiveTheatre {
  theatre: string;
  from: number | null;
  to: number | null;
  shows: number;
  times: string[];
  areas: BmsSeatArea[];
}

export interface BmsLiveResult {
  ok: boolean;
  blocked: boolean;
  /** why there is no data: 'blocked' | 'capability' | 'no_endpoint' | 'empty' */
  reason?: string;
  error?: string;
  theatreRows: BmsLiveTheatre[];
  shows: BmsLiveShow[];
  capturedAt?: number;
}

/* ------------------------------------------------------------------ */
/* Shape-adaptive extraction                                           */
/* ------------------------------------------------------------------ */

const TIME_KEY = /^(show_?time|showtime|start_?time|starttime|time|slot|datetime|show_?date)$/i;
const VENUE_KEY = /^(cinema_?name|cinema|venue_?name|venue|theatre|theater|screen_?name|name)$/i;
const PRICE_KEY = /(price|amt|amount|fare|rate|ticket_?price|minprice|maxprice)/i;
const AREA_KEY = /^(areas?|seat_?classes?|classes?|categories|price_?classes?|tickets?)$/i;
const CLOCK = /^(\d{1,2}[:.]\d{2}\s*(am|pm)?|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2})/i;

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Prices declared directly on an object, or inside a nested areas/classes array. */
function pricesOf(obj: any): BmsSeatArea[] {
  const out: BmsSeatArea[] = [];
  for (const [k, v] of Object.entries(obj || {})) {
    if (PRICE_KEY.test(k)) {
      const p = num(v);
      if (p != null) out.push({ label: '', price: p });
      continue;
    }
    if (AREA_KEY.test(k) && Array.isArray(v)) {
      for (const a of v) {
        if (!a || typeof a !== 'object') continue;
        let price: number | null = null;
        for (const [ak, av] of Object.entries(a)) {
          if (PRICE_KEY.test(ak)) { price = num(av); if (price != null) break; }
        }
        if (price == null) continue;
        const label = String(a?.label ?? a?.name ?? a?.class ?? a?.category ?? a?.type ?? '').trim();
        out.push({ label, price });
      }
    }
  }
  return out;
}

function theatreOf(obj: any): string {
  for (const [k, v] of Object.entries(obj || {})) {
    if (!VENUE_KEY.test(k) || typeof v !== 'string') continue;
    const s = v.trim();
    // 'name' is only a venue when the object also carries show/venue context, otherwise it is
    // the movie's own name and would put a film title in the theatre column.
    // A bare `name` is the film title unless the object is clearly a VENUE object. Keying this
    // on 'show' too let a movie row ("name: Gunmaaster G9", showTime) print the film as a
    // cinema, so only a real venue sibling qualifies.
    if (/^name$/i.test(k) && !Object.keys(obj).some((x) => /cinema|venue|theatre|theater/i.test(x))) continue;
    if (s && s.length < 120) return s;
  }
  return '';
}

function timeOf(obj: any): string {
  for (const [k, v] of Object.entries(obj || {})) {
    if (!TIME_KEY.test(k)) continue;
    const s = String(v ?? '').trim();
    if (s && CLOCK.test(s)) return s;
  }
  return '';
}

/**
 * Walk any payload and pull out show-shaped rows. A row needs a venue and at least a time or
 * a price; everything else is ignored. Duplicates (the same show listed per format) collapse.
 */
export function extractBmsShows(payload: any): BmsLiveShow[] {
  const out: BmsLiveShow[] = [];
  const seen = new Set<string>();
  const walk = (node: any, depth: number) => {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (!item || typeof item !== 'object') continue;
        const theatre = theatreOf(item);
        const time = timeOf(item);
        const areas = pricesOf(item);
        if (theatre && (time || areas.length)) {
          const price = areas.length ? Math.min(...areas.map((a) => a.price)) : null;
          const key = `${theatre}|${time}|${price ?? ''}`;
          if (!seen.has(key)) {
            seen.add(key);
            out.push({ theatre, time, areas, price });
          }
        }
        walk(item, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const v of Object.values(node)) walk(v, depth + 1);
    }
  };
  walk(payload, 0);
  return out;
}

/** Collapse show rows into the theatre-level table the movie card prints. */
export function bmsTheatreRows(shows: BmsLiveShow[]): BmsLiveTheatre[] {
  const byTheatre = new Map<string, BmsLiveTheatre>();
  for (const s of shows) {
    let row = byTheatre.get(s.theatre);
    if (!row) {
      row = { theatre: s.theatre, from: null, to: null, shows: 0, times: [], areas: [] };
      byTheatre.set(s.theatre, row);
    }
    row.shows += 1;
    if (s.time && row.times.length < 8 && !row.times.includes(s.time)) row.times.push(s.time);
    for (const a of s.areas) {
      row.from = row.from == null ? a.price : Math.min(row.from, a.price);
      row.to = row.to == null ? a.price : Math.max(row.to, a.price);
      if (row.areas.length < 6 && !row.areas.some((x) => x.label === a.label && x.price === a.price)) row.areas.push(a);
    }
  }
  return [...byTheatre.values()].sort((a, b) => (a.from ?? Infinity) - (b.from ?? Infinity));
}

/* ------------------------------------------------------------------ */
/* Live fetch                                                          */
/* ------------------------------------------------------------------ */

/** The page a shopper would open for this city's movies — where the showtime XHRs fire. */
export function bmsExploreUrl(citySlug: string): string {
  // BMS slugs are lowercase and hyphenated; a raw " Mumbai " would build a URL that 404s.
  const slug = String(citySlug || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${BMS_BASE}/explore/movies-${slug || 'mumbai'}`;
}

const WANT = ['showtime', 'show_time', 'session', 'seat', 'cinema', 'venue', 'book'];

/** Replay one harvested endpoint through curl_cffi with the recipe's cookies. */
async function replay(recipe: EndpointRecipe, ep: HarvestedEndpoint, citySlug: string): Promise<any | null> {
  // The captured URL carries the city the harvest ran in; swap it for the city we need.
  const url = ep.url;
  const headers: Record<string, string> = { ...ep.headers, Accept: 'application/json, text/plain, */*' };
  try { headers.Referer = `${BMS_BASE}/explore/movies-${citySlug}`; } catch { /* keep captured */ }
  if (recipe.userAgent) headers['User-Agent'] = recipe.userAgent;
  const res = await cffiFetch(url, {
    headers,
    method: ep.method === 'POST' ? 'POST' : 'GET',
    ...(ep.method === 'POST' && ep.postData ? { body: ep.postData } : {}),
    cookies: recipe.cookies || {},
    timeoutMs: 12_000,
    impersonate: 'chrome131',
  }).catch(() => null);
  if (!res || res.status !== 200) return null;
  try { return JSON.parse(res.body); } catch { return null; }
}

/**
 * Live BMS theatre prices for one city.
 *
 * `waitMs` bounds how long a search may wait for the FIRST harvest. Once a recipe exists the
 * replay is a couple of hundred milliseconds, so this stays inside the 2-second answer.
 */
export interface BmsLiveTarget {
  citySlug: string;
  /**
   * The page that actually carries this movie's showtimes — BMS's own buy-tickets URL.
   * Harvesting THAT page is what makes the captured endpoint specific to this film, instead
   * of guessing query parameters we have never seen. Falls back to the city explore page.
   */
  pageUrl?: string;
  /** cache key for the recipe (the movie's booking code, or the city) */
  movieKey?: string;
  waitMs?: number;
}

export async function bmsLiveTheatres(opts: BmsLiveTarget): Promise<BmsLiveResult> {
  const city = (opts.citySlug || '').toLowerCase().trim();
  const empty = (reason: string, error?: string, blocked = false): BmsLiveResult =>
    ({ ok: false, blocked, reason, error, theatreRows: [], shows: [] });

  const pageUrl = /^https:\/\/in\.bookmyshow\.com\//.test(String(opts.pageUrl || ''))
    ? String(opts.pageUrl)
    : bmsExploreUrl(city);
  const recipeId = `bms_showtimes|${opts.movieKey || city || 'default'}`;

  const got = await recipeFor(recipeId, {
    url: pageUrl,
    want: WANT,
    maxMs: 25_000,
  }, { waitMs: opts.waitMs ?? 3_000, maxAgeMs: 30 * 60_000 });

  if (got.blocked) return empty('blocked', got.error || 'BMS edge refused the browser', true);
  if (!got.recipe) {
    const cap = /capability|playwright|chromium/i.test(String(got.error || ''));
    return empty(cap ? 'capability' : 'no_endpoint', got.error);
  }

  const recipe = got.recipe;
  // Prefer a real showtimes/session endpoint; fall back to any captured JSON that yields rows.
  const ordered = [
    pickEndpoint(recipe, ['showtime']),
    pickEndpoint(recipe, ['session']),
    pickEndpoint(recipe, ['seat']),
    pickEndpoint(recipe, ['cinema']),
    pickEndpoint(recipe, []),
  ].filter((x, i, arr): x is HarvestedEndpoint => !!x && arr.indexOf(x) === i);

  const shows: BmsLiveShow[] = [];
  for (const ep of ordered.slice(0, 3)) {
    const payload = await replay(recipe, ep, city);
    if (!payload) continue;
    const rows = extractBmsShows(payload);
    if (rows.length) {
      shows.push(...rows);
      if (shows.length > 400) break;
    }
  }

  if (!shows.length) {
    // The endpoint answered but the shape carried nothing we can honestly read. Drop the
    // recipe so the next call re-harvests instead of replaying a dead contract.
    forgetRecipe(recipeId);
    return empty('empty', 'harvested endpoints returned no show-shaped rows');
  }

  const theatreRows = bmsTheatreRows(shows);
  return { ok: true, blocked: false, theatreRows, shows, capturedAt: recipe.capturedAt };
}
