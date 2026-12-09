/**
 * Nominatim geo proxy (owner request 17 Oct: Uber-style drag-and-drop map pinpoint
 * for Cab & Ride). The browser must not call Nominatim directly (usage policy: proper
 * User-Agent, max 1 req/s, caching) — so the backend proxies both directions:
 *   GET /api/geo/search?q=...   forward geocoding, India-bounded, 6 results
 *   GET /api/geo/reverse?lat=&lng=   reverse geocoding for a dropped pin
 * In-memory TTL cache (24h, capped) + a 1.1s min-interval throttle keep us polite.
 * Open data (ODbL) — no API keys, no third-party aggregator, nothing fabricated:
 * what Nominatim does not know is returned as-is (nulls included).
 */
import { log } from './logger';
import { canonicalCity, isKnownCity, knownCityInText } from './cityAlias';

const UA = 'Try1SecondBot/1.0 (https://www.try1second.com; independent metasearch)';
const NOMINATIM = 'https://nominatim.openstreetmap.org';

interface CacheEntry { at: number; value: any }
const cache = new Map<string, CacheEntry>();
const CACHE_MS = 24 * 60 * 60_000;
const CACHE_MAX = 800;

let lastCallAt = 0;
const MIN_INTERVAL_MS = 1_100;

async function throttledNominatim(path: string): Promise<any | null> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const wait = lastCallAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
  try {
    const r = await fetchRetry(`${NOMINATIM}${path}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) { log.warn('GeoProxy', `Nominatim HTTP ${r.status} for ${path.slice(0, 60)}`); return null; }
    const value = await r.json();
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(path, { at: Date.now(), value });
    return value;
  } catch (e: any) {
    log.warn('GeoProxy', `Nominatim unreachable: ${String(e?.message || e).slice(0, 80)}`);
    return null;
  }
}

export interface GeoPlace {
  lat: number;
  lng: number;
  label: string;
}

/**
 * TRANSPORT RETRY (owner 9 Dec: "cab vertical mai kabhi ola aata hai, kabhi rapido ... kabhi ni aata hai").
 *
 * Measured on production: w_cab_ola failed with "fetch failed" (UNKNOWN) and w_cab_rapido with
 * "Rapido live fares failed: fetch failed" - both were killed by the GEOCODER, not by their own APIs. A single
 * undici transport error (ECONNRESET / socket hang up) on photon/nominatim threw away the whole partner for that
 * search, which is exactly the on-off behaviour the owner sees. Transport errors are transient here, so they are
 * retried with a short backoff before a lookup is allowed to fail.
 */
async function fetchRetry(url: string, init: RequestInit = {}, attempts = 3): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      lastError = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 200 + i * 400));
    }
  }
  throw lastError;
}

export async function geoSearch(q: string, limit = 6): Promise<GeoPlace[]> {
  const clean = q.trim().slice(0, 120);
  if (clean.length < 2) return [];
  const path = `/search?q=${encodeURIComponent(clean)}&countrycodes=in&format=jsonv2&limit=${limit}&addressdetails=0`;
  const rows = await throttledNominatim(path);
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r: any) => r.lat && r.lon)
    .map((r: any) => ({ lat: Number(r.lat), lng: Number(r.lon), label: String(r.display_name || '').slice(0, 200) }));
}

export interface GeoReverse {
  lat: number;
  lng: number;
  address: string;
  locality: string;
  city: string;
  state?: string;
  pincode?: string;
}

/**
 * The CITY a coordinate belongs to, never the revenue village Nominatim happens to name.
 *
 * Owner 2 Dec 2026: "location chip use my current location deta hai, city nahi". A fix inside Indore
 * district resolved to `village: "Tillore Khurd"`, so the app chip (and the city every search was
 * sent with) read "Tillore Khurd" instead of "Indore" - while the address line right next to it said
 * "... Bhicholi Hapsi Tahsil, Indore, Madhya Pradesh". A village/hamlet/county is an administrative
 * unit, not a shopper's city: city-level fields win, and when none is present the real city is read
 * out of the address hierarchy with the shared city vocabulary.
 */
function resolveCity(candidates: Array<string | undefined>, hierarchy: string): string {
  for (const c of candidates) {
    const t = String(c || '').trim();
    if (!t) continue;
    const canon = canonicalCity(t);
    if (canon && isKnownCity(canon)) return canon;
  }
  const found = knownCityInText(hierarchy);
  if (found) return found;
  const first = candidates.map((c) => String(c || '').trim()).find(Boolean) || '';
  return canonicalCity(first) || first;
}

export async function geoReverse(lat: number, lng: number): Promise<GeoReverse | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const la = lat.toFixed(6), lo = lng.toFixed(6);
  const path = `/reverse?lat=${la}&lon=${lo}&format=jsonv2&zoom=18&addressdetails=1`;
  const row = await throttledNominatim(path);
  const a = row?.address;
  if (!row || !a) return null;
  const locality = a.road || a.pedestrian || a.neighbourhood || a.suburb || a.hamlet || a.quarter || '';
  const hierarchy = String(row.display_name || '');
  const city = resolveCity(
    [a.city, a.town, a.municipality, a.city_district, a.village, a.hamlet, a.county, a.state_district],
    `${hierarchy} ${a.state || ''}`,
  );
  return {
    lat, lng,
    address: String(row.display_name || `${locality} ${city}`.trim()).slice(0, 220),
    locality: String(locality).slice(0, 80),
    city: String(city).slice(0, 60),
    state: a.state ? String(a.state).slice(0, 60) : undefined,
    pincode: /^\d{6}$/.test(String(a.postcode || '')) ? String(a.postcode) : undefined,
  };
}

const PHOTON = 'https://photon.komoot.io/api/';

export interface GeoSuggestPlace {
  name: string;
  address: string;
  street?: string;
  colony?: string;
  city?: string;
  state?: string;
  pincode?: string;
  lat: number;
  lng: number;
  kind: string;
  distanceKm?: number;
}

let lastPhotonAt = 0;
const PHOTON_MIN_INTERVAL_MS = 120;

function photonQuery(path: string): string {
  try {
    return new URLSearchParams(path.replace(/^\?/, '')).get('q')?.trim().slice(0, 120) || '';
  } catch {
    return '';
  }
}

/** Convert Nominatim results into the GeoJSON shape used by the Photon mapper. */
async function nominatimFallbackForPhoton(path: string): Promise<any | null> {
  const q = photonQuery(path);
  if (!q) return null;
  const rows = await throttledNominatim(`/search?q=${encodeURIComponent(q)}&countrycodes=in&format=jsonv2&limit=10&addressdetails=1`);
  if (!Array.isArray(rows)) return null;
  return {
    features: rows
      .filter((r: any) => r?.lat && r?.lon)
      .map((r: any) => ({
        geometry: { coordinates: [Number(r.lon), Number(r.lat)] },
        properties: {
          name: String(r.name || r.display_name || '').split(',')[0].trim(),
          street: r.address?.road || r.address?.pedestrian,
          district: r.address?.suburb || r.address?.neighbourhood || r.address?.city_district,
          city: r.address?.city || r.address?.town || r.address?.village || r.address?.county,
          state: r.address?.state,
          postcode: r.address?.postcode,
          type: r.type || 'place',
        },
      })),
  };
}

/**
 * PHOTON CIRCUIT (owner 4 Dec, boot log: "Photon unreachable: fetch failed; using Nominatim fallback" twice in a row).
 * Every call waited its full timeout before falling back, so one dead Photon added seconds to every geo request. Now a
 * failure trips a short circuit: later calls go straight to Nominatim, and the free mirror is retried after 5 minutes.
 */
let photonDownUntil = 0;
const PHOTON_DOWN_MS = 5 * 60_000;
const PHOTON_TIMEOUT_MS = 2_500;

async function throttledPhoton(path: string): Promise<any | null> {
  const hit = cache.get(`photon:${path}`);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  if (Date.now() < photonDownUntil) return nominatimFallbackForPhoton(path);
  const wait = lastPhotonAt + PHOTON_MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastPhotonAt = Date.now();
  try {
    const r = await fetchRetry(`${PHOTON}${path}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(PHOTON_TIMEOUT_MS),
    });
    if (r.ok) {
      const value = await r.json();
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(`photon:${path}`, { at: Date.now(), value });
      return value;
    }
    if (r.status >= 500 || r.status === 429) photonDownUntil = Date.now() + PHOTON_DOWN_MS;
    log.warn('GeoProxy', `Photon HTTP ${r.status} for ${path.slice(0, 60)}; using Nominatim fallback`);
  } catch (e: any) {
    photonDownUntil = Date.now() + PHOTON_DOWN_MS;
    log.warn('GeoProxy', `Photon unreachable: ${String(e?.message || e).slice(0, 80)}; using Nominatim fallback for 5 min`);
  }
  const fallback = await nominatimFallbackForPhoton(path);
  if (fallback && cache.size < CACHE_MAX) cache.set(`photon:${path}`, { at: Date.now(), value: fallback });
  return fallback;
}

export function photonFeatureToPlace(f: any, near?: { lat: number; lng: number }): GeoSuggestPlace | null {
  const c = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
  if (c.length < 2) return null;
  const p = f.properties || {};
  const name = String(p.name || '').trim();
  const street = String(p.street || '').trim() || undefined;
  const colony = String(p.district || '').trim() || String(p.locality || '').trim() || String(p.suburb || '').trim() || String(p.neighbourhood || '').trim() || undefined;
  // Same rule as geoReverse: a village/county in the suggestion is not the city the search needs.
  const city = resolveCity(
    [p.city, p.town, p.municipality, p.city_district, p.county],
    [p.name, p.street, p.district, p.locality, p.suburb, p.neighbourhood, p.city, p.county, p.state].filter(Boolean).join(' '),
  ) || undefined;
  const state = String(p.state || '').trim() || undefined;
  const pincode = /^\d{6}$/.test(String(p.postcode || '')) ? String(p.postcode) : undefined;
  const hn = String(p.housenumber || '').trim();
  const parts: string[] = [];
  const push = (v?: string) => { const t = String(v || '').trim(); if (t && !parts.some((x) => x.toLowerCase() === t.toLowerCase())) parts.push(t); };
  if (hn && street) push(`${hn}, ${street}`); else push(hn || street);
  push(colony); push(city); push(state);
  const lat = Number(c[1]);
  const lng = Number(c[0]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const place: GeoSuggestPlace = {
    name: name || street || colony || city || 'Unnamed place', address: parts.join(', ').slice(0, 240),
    street, colony, city, state, pincode, lat, lng, kind: String(p.type || p.osm_value || '').slice(0, 40),
  };
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const R = 6371;
    const dLat = ((lat - near.lat) * Math.PI) / 180;
    const dLng = ((lng - near.lng) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((near.lat * Math.PI) / 180) * Math.cos((lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    place.distanceKm = Math.round(R * 2 * Math.asin(Math.sqrt(a)) * 10) / 10;
  }
  return place;
}

export async function geoSuggest(q: string, opts: { lat?: number; lng?: number; limit?: number } = {}): Promise<GeoSuggestPlace[]> {
  const clean = q.trim().slice(0, 120);
  if (clean.length < 2) return [];
  const limit = Math.min(Math.max(opts.limit ?? 8, 1), 10);
  const bias = Number.isFinite(opts.lat) && Number.isFinite(opts.lng) && Math.abs(opts.lat as number) <= 90
    ? `&lat=${(opts.lat as number).toFixed(5)}&lon=${(opts.lng as number).toFixed(5)}` : '';
  const data = await throttledPhoton(`?q=${encodeURIComponent(clean)}&limit=${limit}&lang=en${bias}`);
  const feats = Array.isArray(data?.features) ? data.features : [];
  const near = Number.isFinite(opts.lat) && Number.isFinite(opts.lng) ? { lat: opts.lat!, lng: opts.lng! } : undefined;
  return feats.map((f: any) => photonFeatureToPlace(f, near)).filter((p: GeoSuggestPlace | null): p is GeoSuggestPlace => p !== null).slice(0, limit);
}
