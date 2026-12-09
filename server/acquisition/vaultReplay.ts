/**
 * The vault: replay a seller's own data endpoint with curl_cffi, so the edge cannot block us.
 *
 * OWNER 9 Dec: "rung kl tho chalaya tha usko curl cffi se endpoint le kr kyun ni worker aisa bna dete ki DataDome/Akamai
 * rok hi naa ske next time se".
 *
 * WHY THIS SHAPE. MEASURED today on this host with the real system Chrome:
 *   Booking.com  -> HTTP 202 (DataDome) and ZERO data endpoints captured
 *   MakeMyTrip   -> HTTP 200 with an empty title (Akamai stub) and ZERO data endpoints captured
 * The local harvest browser cannot win those two edges, so "harvest locally and replay" was never going to work for
 * them. A real PHONE can: it is the exact client those edges are built to serve. So the split is:
 *
 *   harvest (rare, on a phone)   the phone loads the page in its WebView, records the XHR/fetch calls the page itself
 *                                made, plus the cookies the edge accepted, and hands them back. Banked as a recipe.
 *   replay  (hot, ~300ms)        curl_cffi re-issues that exact endpoint with those cookies and headers. No browser,
 *                                no render, live data, for every user.
 *
 * A recipe is a cache of credentials the edge already accepted — never a bypass. When the edge revokes it, the replay
 * reports `blocked`, the recipe is dropped, and the next search asks a phone for a fresh one. Nothing is invented: if
 * there is no recipe and no phone, the answer is "not available", not a guess.
 */
import { cffiFetch } from '../common/curlCffiFetch';
import { log } from '../common/logger';
import { isGatedResponse } from '../sources/edgeRelay';
import { getRecipe, putRecipe, forgetRecipe, pickEndpoint, type EndpointRecipe } from './endpointRecipe';
import { requestDeviceHarvest, harvestRecipeId, deviceHarvestAvailable, type EndpointRecipeLike } from '../egress/devicePool';

export interface VaultTarget {
  /** stable id for the LOCAL harvest recipe (e.g. 'booking_hotels') */
  id: string;
  /** the page a human would open for this data */
  pageUrl: string;
  /** substrings that mark a request as the data endpoint */
  want: string[];
  /** every one of these must appear in the endpoint url (case-insensitive) */
  must: string[];
  /** tie-breakers, highest first */
  prefer?: string[];
  /** headers the endpoint itself expects on top of the recipe's own */
  headers?: Record<string, string>;
  /** how long a banked recipe may be reused */
  maxAgeMs?: number;
  /** replay deadline */
  timeoutMs?: number;
  /** test seam */
  fetchImpl?: typeof cffiFetch;
}

export interface VaultReplay {
  body: string;
  endpoint: string;
  /** 'device' = a phone captured it, 'local' = our stealth browser did */
  via: 'device' | 'local';
  ageMs: number;
}

const cookieHeader = (cookies: Record<string, string> | undefined): string =>
  Object.entries(cookies || {}).map(([k, v]) => `${k}=${v}`).join('; ');

/** Choose the endpoint to replay from a banked recipe, preferring one the page itself used successfully. */
export function endpointFor(
  recipe: EndpointRecipe | EndpointRecipeLike,
  must: string[],
  prefer: string[] = [],
): EndpointRecipeLike['requests'][number] | null {
  const asRecipe = recipe as EndpointRecipe;
  const picked = pickEndpoint(asRecipe, must, prefer);
  if (picked) return picked as any;
  // Fall back to a manual match: pickEndpoint expects the vault's own recipe type, and a phone recipe is a subset.
  const lower = (s: string) => String(s || '').toLowerCase();
  const hit = (recipe.requests || []).find((r) => must.every((m) => lower(r.url).includes(lower(m))));
  return hit || null;
}

/**
 * Replay the seller's data endpoint. Returns null (never throws, never invents) when:
 *  - no recipe is banked and no phone is online to harvest one,
 *  - the endpoint cannot be found in the recipe,
 *  - the edge refuses the replay (challenge page / 4xx / empty).
 */
export async function vaultReplay(target: VaultTarget): Promise<VaultReplay | null> {
  const fetchImpl = target.fetchImpl || cffiFetch;
  const maxAge = target.maxAgeMs ?? 45 * 60_000;
  let host = '';
  try { host = new URL(target.pageUrl).hostname.toLowerCase(); } catch { return null; }

  const fresh = (r: { capturedAt?: number } | null): boolean => !!r && Date.now() - Number(r.capturedAt || 0) < maxAge;

  // 1. A phone's recipe wins: it is the one a real device earned.
  let recipe: EndpointRecipe | EndpointRecipeLike | null = getRecipe(harvestRecipeId(host));
  let via: 'device' | 'local' = 'device';
  if (!fresh(recipe)) {
    const local = getRecipe(target.id);
    if (fresh(local)) { recipe = local; via = 'local'; }
    else recipe = null;
  }

  // 2. Nothing banked: ask a phone, and wait only as long as the caller can afford.
  if (!recipe) {
    const harvested = await requestDeviceHarvest(target.pageUrl, target.want, { waitMs: 9_000, timeoutMs: 20_000 });
    if (harvested) { recipe = harvested; via = 'device'; }
  }
  if (!recipe) return null;

  // 3. The endpoint itself.
  const endpoint = endpointFor(recipe, target.must, target.prefer);
  if (!endpoint) return null;

  const headers: Record<string, string> = {
    ...(endpoint.headers || {}),
    ...(target.headers || {}),
  };
  const jar = cookieHeader(recipe.cookies);
  if (jar) headers.cookie = jar;
  // Never let a stale content-length from the captured request truncate the replay.
  delete headers['content-length'];
  delete headers['Content-Length'];
  delete headers['accept-encoding'];
  delete headers['Accept-Encoding'];

  try {
    const res = await fetchImpl(endpoint.url, {
      method: (endpoint.method || 'GET') as 'GET' | 'POST',
      headers,
      ...(endpoint.postData ? { body: endpoint.postData } : {}),
      timeoutMs: target.timeoutMs ?? 12_000,
      impersonate: 'chrome',
    } as any);
    const body = String(res.body || '');
    const status = Number(res.status) || 0;
    // A refusal is a refusal: drop the recipe so the next search harvests again instead of replaying a dead token.
    if (status >= 400 || !body.trim() || isGatedResponse(status, body, { minHtmlBytes: 400 })) {
      forgetRecipe(harvestRecipeId(host));
      forgetRecipe(target.id);
      log.warn('Vault', 'replay refused, recipe dropped', { host, status, bytes: body.length });
      return null;
    }
    log.info('Vault', 'replayed seller endpoint', { host, via, bytes: body.length, status });
    return { body, endpoint: endpoint.url, via, ageMs: Date.now() - Number(recipe.capturedAt || 0) };
  } catch (e: any) {
    forgetRecipe(harvestRecipeId(host));
    log.warn('Vault', 'replay failed, recipe dropped', { host, error: String(e?.message || e).slice(0, 100) });
    return null;
  }
}

/** Is a replay possible for this page right now (banked recipe or a phone that can harvest)? Cheap, no network. */
export function vaultReady(pageUrl: string, id?: string): boolean {
  let host = '';
  try { host = new URL(pageUrl).hostname.toLowerCase(); } catch { return false; }
  return Boolean(getRecipe(harvestRecipeId(host)) || (id && getRecipe(id)) || deviceHarvestAvailable(host));
}

/** Bank a recipe directly (admin/backfill, or a test). */
export function bankRecipe(recipe: EndpointRecipe): void {
  putRecipe(recipe.id, recipe);
}
