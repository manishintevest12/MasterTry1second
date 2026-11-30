/**
 * BookMyShow parser (browserless reverse engineering, MODULE 3 factory child).
 *
 * Endpoint (reverse-engineered from in.bookmyshow.com production webpack bundles,
 * modules 6161/74318): GET https://in.bookmyshow.com/api/explore/v1/discover/movies-{RegionSlug}
 *   params:  region={RegionCode}&embedded=true
 *   headers: x-app-code: WEB, x-platform-code: DESKTOP-WEB, x-region-code: {RegionCode}, x-bms-id: 1
 *   transport: curl_cffi Safari TLS impersonation (Akamai blocks Node/undici + plain curl with 403).
 * Region code/slug resolve from the public CDN cache in.bmscdn.com/discovery-catalog/response-cache/regions.json.
 *
 * Self-healing hooks (scraper_configs policy): if this endpoint drifts (404/schema),
 * the DynamicScannerEngine re-scans the public JS bundles for the EXPLORE_API_BASE_URL /
 * discovery path constants and updates the config cache — see docs/ + migration 007.
 *
 * Honesty: card payload carries no ticket price (showtimes load only in the booking
 * flow). We emit price-less offers with the real BMS deeplink and real poster; we
 * NEVER invent a price. Strict token matching: when the user searched a movie
 * name, only cards containing every query token survive (owner mandate).
 */
import type { RawSourceItem, SourceConfig } from '../../types';
import { newRawItem } from '../../sources/contract';

const REGIONS_URL = 'https://in.bmscdn.com/discovery-catalog/response-cache/regions.json';
const DISCOVER_BASE = 'https://in.bookmyshow.com/api/explore/v1/discover';
const DEFAULT_REGION = { regionCode: 'BANG', regionSlug: 'bengaluru', regionName: 'Bengaluru' };
/** OWNER 30 Nov: BookMyShow's region list is a 700 KB CDN file and the fetch does not always land from the app
 *  server (proxy/challenge layer), which left `regionsCache` without the shopper's city and sent every such search
 *  to Bengaluru. These codes are the ones the vertical actually gets asked for; the CDN list still wins whenever it
 *  loads, so this is a floor, not a replacement. Verified against in.bmscdn.com/discovery-catalog/.../regions.json. */
const REGION_CODE_FALLBACK: Record<string, string> = {
  indore: 'IND', bhopal: 'BHOP', ujjain: 'UJJN', jaipur: 'JAIP', mumbai: 'MUMB', delhi: 'NCR',
  'new delhi': 'NCR', noida: 'NCR', gurugram: 'NCR', gurgaon: 'NCR', bengaluru: 'BANG',
  bangalore: 'BANG', hyderabad: 'HYD', pune: 'PUNE', chennai: 'CHEN', kolkata: 'KOLK',
  ahmedabad: 'AHME', surat: 'SURA', lucknow: 'LUCK', nagpur: 'NAGP', patna: 'PATN',
  chandigarh: 'CHDR', coimbatore: 'COIM', kochi: 'KOCH', visakhapatnam: 'VISA', vadodara: 'VADO',
  raipur: 'RAIP', ranchi: 'RANC', agra: 'AGRA', varanasi: 'VARA', kanpur: 'KANP',
  ludhiana: 'LUDH', nashik: 'NASI', madurai: 'MADU', guwahati: 'GUWA', mysuru: 'MYSO', dehradun: 'DEHR',
};

export interface BmsRegion {
  regionCode: string;
  regionSlug: string;
  regionName: string;
}

interface RegionsCacheShape {
  at: number;
  regions: BmsRegion[];
  aliases: Map<string, BmsRegion>;
}
let regionsCache: RegionsCacheShape | null = null;

export function normCity(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Resolve a user city to BMS RegionCode + slug from the public CDN region cache (24h TTL). */
export async function resolveBmsRegion(city: string | undefined, fetchJson: (url: string) => Promise<any>): Promise<BmsRegion> {
  const want = normCity(city || '');
  if (!regionsCache || Date.now() - regionsCache.at > 24 * 3600_000) {
    const j = await fetchJson(REGIONS_URL);
    const all: any[] = [...(j?.BookMyShow?.TopCities || []), ...(j?.BookMyShow?.OtherCities || [])];
    const regions: BmsRegion[] = all.map((r) => ({
      regionCode: String(r.RegionCode || ''),
      regionSlug: String(r.RegionSlug || '').toLowerCase(),
      regionName: String(r.RegionName || ''),
    })).filter((r) => r.regionCode && r.regionSlug);
    const aliases = new Map<string, BmsRegion>();
    for (const r of regions) {
      aliases.set(normCity(r.regionName), r);
      const aliasRaw: string[] = Array.isArray(all.find((x) => x.RegionCode === r.regionCode)?.Alias) ? all.find((x) => x.RegionCode === r.regionCode).Alias : [];
      for (const a of aliasRaw) aliases.set(normCity(a), r);
    }
    regionsCache = { at: Date.now(), regions, aliases };
  }
  if (want) {
    const hit = regionsCache.aliases.get(want) || regionsCache.regions.find((r) => normCity(r.regionName).startsWith(want));
    if (hit) return hit;
    // OWNER 30 Nov ("city mai bookmyshow pr sirf banglore city aa raha hai"): an unresolved city fell through to
    // DEFAULT_REGION, so a shopper in Indore or Bhopal was shown Bengaluru cinemas and Bengaluru prices - the city
    // he asked for was silently replaced by ours. A REQUESTED city now stays the target: BMS resolves by slug, and
    // an empty RegionCode only means we could not look the code up, never that the answer is Bengaluru. Bengaluru
    // remains the default for the one case it was written for: no city at all.
    const code = REGION_CODE_FALLBACK[want];
    return {
      regionCode: code || '',
      regionSlug: code ? want.replace(/\s+/g, '-') : want.replace(/\s+/g, '-'),
      regionName: String(city || '').trim() || DEFAULT_REGION.regionName,
    };
  }
  return { regionCode: DEFAULT_REGION.regionCode, regionSlug: DEFAULT_REGION.regionSlug, regionName: DEFAULT_REGION.regionName };
}

/** Extract the movie-name tokens from a parsed entity, stripping generic/location words.
 *  "jailer 2 movie tickets bengaluru" -> "jailer 2". Returns '' for browse-style queries. */
/**
 * The city the USER TYPED wins over the device/profile city ("movies in mumbai" from an Indore
 * device must show Mumbai shows). Only fires when, after stripping movie noise, exactly one
 * non-noise token remains AND that token is a BookMyShow region name/alias (400+ cities) —
 * so "chennai express" stays a movie title, never a city browse.
 */
const MOVIE_QUERY_NOISE = /\b(movie|movies|ticket|tickets|show|shows|showing|showtime|showtimes|today|tonight|now|near|me|latest|current|cinema|cinemas|this|weekend|book|buy|watch|bms|near\s+me)\b/gi;
export async function cityFromMovieQuery(raw: string, fallback: string | undefined, fetchJson: (url: string) => Promise<any>): Promise<string | undefined> {
  const cleaned = normCity(String(raw || '').replace(MOVIE_QUERY_NOISE, ' ').replace(/[^a-z\s]/gi, ' '));
  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length !== 1) return fallback;
  try {
    await resolveBmsRegion(fallback || tokens[0], fetchJson); // warms the alias-aware regionsCache
    if (regionsCache) {
      const r = regionsCache.aliases.get(tokens[0]);
      if (r) return r.regionName;
    }
  } catch { /* region list unreachable: keep the device city */ }
  return fallback;
}

export function extractMovieQuery(entity: string, cityTokens: string[]): string {
  const clean = entity.toLowerCase().split(/[^a-z0-9]+/).filter((w) =>
    w && !cityTokens.includes(w) &&
    !['movie', 'movies', 'tickets', 'ticket', 'show', 'shows', 'today', 'now', 'showing', 'near', 'in', 'the', 'latest', 'current'].includes(w));
  return clean.join(' ');
}


/** Owner 23 Oct ('koi v vertical results de hi ni raha app pr'): experience chips
 * like "IMAX 3D evening show with recliner" or "Weekend tickets under ₹350" are
 * NOT movie titles — strict title matching dropped every card and the whole
 * movies vertical served zero for them. Such queries are treated as honest city
 * discovery: every now-showing card is returned (the live sources already carry
 * the format/showtime attributes the user asked for). Title-like queries keep
 * the strict filter untouched. */
const EXPERIENCE_TOKENS = new Set([
  'imax', '3d', '2d', '4dx', 'dolby', 'atmos', 'recliner', 'recliners', 'recline',
  'seat', 'seats', 'evening', 'morning', 'afternoon', 'night', 'weekend', 'weekday',
  'show', 'shows', 'showtime', 'showtimes', 'under', 'below', 'within', 'price',
  'prices', 'cheap', 'cheaper', 'budget', 'premium', 'luxury', 'luxe', 'with',
  'experience', 'format', 'screen', 'screens', 'rs', 'inr', 'only', 'best', 'good',
  // standard search stopwords (kept in sync with extractMovieQuery/matchesQuery)
  'ticket', 'tickets', 'movie', 'movies', 'today', 'now', 'showing', 'latest',
  'current', 'near', 'se', 'le', 'ki', 'ka', 'ke', 'aur', 'ya',
]);
export function isExperienceOnlyQuery(q: string): boolean {
  const toks = normCity(q).split(' ').filter(Boolean);
  if (!toks.length) return false;
  return toks.every((t) => EXPERIENCE_TOKENS.has(t) || /^[\d.,\u20b9]+$/.test(t));
}
/** Strict title matching stays for real titles; experience-only chips become city discovery. */
export function effectiveMovieQuery(q: string): string {
  return isExperienceOnlyQuery(q) ? '' : q;
}

/** Strict token matching: every query token must appear in the title (owner mandate, no fuzzy substitutes). */
export function matchesQuery(title: string, query: string): boolean {
  const toks = normCity(query).split(' ').filter((t) => t.length > 1 && !['in', 'near', 'movie', 'movies', 'tickets', 'ticket', 'show', 'shows', 'today', 'now', 'showing'].includes(t));
  if (!toks.length) return true;
  const hay = normCity(title);
  return toks.every((t) => hay.includes(t));
}

export function bmsDiscoverUrl(region: BmsRegion, healedBase?: string | null): string {
  // Self-healing: an override re-derived from the site's public JS bundles (DynamicScannerEngine)
  // wins over the code default when present and well-formed.
  const base = healedBase && /^https:\/\/in\.bookmyshow\.com\//.test(healedBase) ? healedBase.replace(/\/$/, '') : DISCOVER_BASE;
  return `${base}/movies-${region.regionSlug}?region=${encodeURIComponent(region.regionCode)}&embedded=true`;
}

export function bmsDiscoverHeaders(region: BmsRegion): Record<string, string> {
  return {
    Accept: 'application/json',
    'x-app-code': 'WEB',
    'x-platform-code': 'DESKTOP-WEB',
    'x-region-code': region.regionCode,
    'x-bms-id': '1',
  };
}

/** Parse discovery listings into offers. Filtered strictly by the movie query when one was typed. */
/**
 * Canonical BMS "buytickets" URL for a movie + region + date (owner 27 Oct: the Book
 * CTA landed on the movie page and the user had to re-pick city/date/theatre).
 * LIVE-VERIFIED 27 Oct: the legacy `/buytickets/{slug}/movie-{REGION}-{EVENT}-MT/{YYYYMMDD}`
 * form 301s to `https://in.bookmyshow.com/movies/{REGION}/{regionSlug}/buytickets/{EVENT}/{YYYYMMDD}`
 * and returns 200 with that movie's cinema/showtime list already loaded.
 */
export function bmsBuyTicketsUrl(region: BmsRegion, eventCode: string, dateISO?: string | null): string {
  const code = String(eventCode || '').trim();
  if (!code || !region?.regionCode || !region?.regionSlug) return '';
  // Only movie event codes ("ET…") render a showtime list; anything else (an "EG…"
  // event id) would land on "There are no shows available in this region".
  if (!/^ET\d{6,}$/i.test(code)) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(dateISO || '')) ? String(dateISO) : istTodayISO();
  return `https://in.bookmyshow.com/movies/${region.regionCode}/${region.regionSlug}/buytickets/${encodeURIComponent(code)}/${d.replace(/-/g, '')}`;
}

/** Today's date in IST as YYYY-MM-DD (BMS showtimes are always dated in IST). */
export function istTodayISO(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + (5 * 60 + 30) * 60_000);
  return ist.toISOString().slice(0, 10);
}

/**
 * Booking code for a BMS movie (owner 27 Oct, LIVE-VERIFIED):
 * the discover card `id` is an EVENT code ("EG...") and a buytickets URL built from it
 * renders "There are no shows available in this region". The code in the card's
 * ctaUrl (".../movies/indore/pehla-pyaar-dosri-baar/ET00517731" -> "ET00517731") is the
 * one BMS itself uses and returns the real cinema+showtime list (258 KB, 7 Indore
 * cinemas verified 27 Oct). Returns '' when the URL carries no usable code.
 */
export function bmsBookingCode(pageUrl: string): string {
  const parts = String(pageUrl || '').split('/movies/')[1]?.split('/').filter(Boolean) || [];
  const last = parts[parts.length - 1] || '';
  return /^[A-Z]{2}\d{6,}$/i.test(last) ? last.toUpperCase() : '';
}

/** Movie slug from a BMS movie page URL (".../movies/indore/pehla-pyaar/ET1" -> "pehla-pyaar"). */
export function bmsMovieSlug(pageUrl: string): string {
  const parts = String(pageUrl || '').split('/movies/')[1]?.split('/').filter(Boolean) || [];
  return parts.length >= 2 ? parts[1] : '';
}

export function parseMovieCards(payload: any, source: SourceConfig, region: BmsRegion, query: string, fingerprint: string): RawSourceItem[] {
  const listings: any[] = Array.isArray(payload?.listings) ? payload.listings : [];
  const seen = new Set<string>();
  const out: RawSourceItem[] = [];
  for (const L of listings) {
    for (const card of L?.cards || []) {
      const ctaUrl: string = String(card?.ctaUrl || '');
      if (!ctaUrl.startsWith('https://in.bookmyshow.com/movies/')) continue; // promo/venue cards are not movie offers
      const text: any[] = Array.isArray(card?.text) ? card.text : [];
      const title = String(text[0]?.components?.[0]?.text || '').trim();
      if (!title || title.length > 120) continue;
      const eventCode = String(card?.id || '');
      const pageCode = bmsBookingCode(ctaUrl);
      const key = eventCode || ctaUrl;
      if (seen.has(key)) continue;
      if (query && !matchesQuery(title, query)) continue; // strict token boundary — drop, never substitute
      seen.add(key);
      const poster = String(card?.image?.url || '');
      const cert = String(text[1]?.components?.[0]?.text || '');
      const lang = String(text[2]?.components?.[0]?.text || '');
      out.push(newRawItem(source, {
        title: title.slice(0, 200),
        seller: 'BookMyShow',
        // Book must land on THIS movie's showtimes for the user's city/date, not the
        // movie page (owner 27 Oct). Falls back to the movie page when the event
        // code is missing.
        // Booking code MUST be the one from the page URL (ET…); the card id (EG…) is an
        // event code whose buytickets page says "no shows available" — LIVE-VERIFIED.
        sellerUrl: bmsBuyTicketsUrl(region, pageCode) || ctaUrl,
        availability: 'in_stock', // now-showing in this region per BMS itself
        location: { city: region.regionName },
        attributes: {
          ...(poster ? { image_url: poster } : {}),
          ...(cert ? { certification: cert } : {}),
          ...(lang ? { language: lang } : {}),
          ...(eventCode ? { event_code: eventCode } : {}),
          movie_page_url: ctaUrl,
          ...(pageCode ? { booking_code: pageCode } : {}),
          ...(pageCode ? { booking_url: bmsBuyTicketsUrl(region, pageCode) } : {}),
          platform: 'BookMyShow',
        },
        evidence: {
          sourceUrl: bmsDiscoverUrl(region),
          sourceReference: eventCode || key,
          rawFingerprint: fingerprint,
          extractedFields: ['title', ...(poster ? ['image'] : []), 'deeplink', ...(cert ? ['certification'] : []), ...(lang ? ['language'] : [])],
        },
      }));
    }
  }
  return out.slice(0, 40);
}

/* ===================== UPCOMING MOVIES (owner 22 Oct: homepage Upcoming section) ===================== */

export interface UpcomingMovie {
  title: string;
  genres: string | null;
  likes: string | null;
  /** Release date exactly as BMS prints it on the poster overlay (base64 in the CDN URL), e.g. '25, Oct 2026'. Never invented. */
  releaseDate: string | null;
  poster: string | null;
  pageUrl: string;
  eventCode: string | null;
}

/** BMS discover URL for the UPCOMING movies tab of a region (verified live 22 Oct: HTTP 200, 28 cards for Indore). */
export function bmsUpcomingUrl(region: BmsRegion, healedBase?: string | null): string {
  const base = healedBase && /^https:\/\/in\.bookmyshow\.com\//.test(healedBase) ? healedBase.replace(/\/$/, '') : DISCOVER_BASE;
  return `${base}/upcoming-movies-${region.regionSlug}?region=${encodeURIComponent(region.regionCode)}&embedded=true`;
}

/** Decode the release-date text BMS bakes into the poster CDN URL (l-text,ie-<base64>,fs-...). Null when absent. */
export function bmsPosterReleaseDate(posterUrl: string): string | null {
  const m = /,ie-([A-Za-z0-9+/=]+),/.exec(posterUrl || '');
  if (!m) return null;
  try {
    const txt = Buffer.from(m[1], 'base64').toString('utf8').trim();
    return /[A-Za-z]{3}.{0,4}\d{4}/.test(txt) ? txt : null;
  } catch {
    return null;
  }
}

/**
 * Likes count BMS bakes into the poster CDN URL for now-showing cards
 * ("...l-text,ie-NTE4SysgTGlrZXM%3D..." decodes to "518K Likes"). Same honest
 * technique as bmsPosterReleaseDate: we only read what BMS itself printed.
 */
export function bmsPosterLikes(posterUrl: string): string | null {
  // A poster URL can bake SEVERAL texts (likes, language, certification); only the
  // segment that actually says "Likes" is the likes count.
  for (const m of String(posterUrl || '').matchAll(/[,:]ie-([A-Za-z0-9+/=%]+)/g)) {
    try {
      const txt = Buffer.from(decodeURIComponent(m[1]), 'base64').toString('utf8').trim();
      if (/Likes?/i.test(txt)) return txt.replace(/\s+/g, ' ');
    } catch { /* try the next segment */ }
  }
  return null;
}

/** Genres from a movie's own BMS page JSON ("genre":["Action","Adventure",...]). */
export function bmsPageGenres(html: string): string | null {
  const m = /"genre":\[([^\]]*)\]/.exec(String(html || ''));
  if (!m) return null;
  const parts = (m[1].match(/"([^"]+)"/g) || []).map((x) => x.replace(/"/g, '').trim()).filter(Boolean);
  return parts.length ? parts.slice(0, 3).join('/') : null;
}

/* ===================== NOW SHOWING (owner 31 Oct: homepage Currently Showing) ===================== */

export interface NowShowingMovie {
  title: string;
  /** BMS certification badge printed on the card ("U", "UA16+", "A"). */
  certification: string | null;
  /** Languages BMS prints under the title ("Hindi, Kannada, Telugu"). */
  languages: string | null;
  poster: string | null;
  pageUrl: string;
  eventCode: string | null;
}

/**
 * Parse BMS's now-showing discovery payload. Same strict card reader as the upcoming tab
 * (only real /movies/ pages, never promo cards), but the text slots differ: the
 * now-showing card prints title, then certification, then languages — not genres.
 */
export function parseNowShowingCards(payload: any, _region: BmsRegion): NowShowingMovie[] {
  const out: NowShowingMovie[] = [];
  const seen = new Set<string>();
  for (const L of payload?.listings || []) {
    for (const card of L?.cards || []) {
      const ctaUrl: string = String(card?.ctaUrl || '');
      if (!ctaUrl.startsWith('https://in.bookmyshow.com/movies/')) continue;
      const text: any[] = Array.isArray(card?.text) ? card.text : [];
      const title = String(text[0]?.components?.[0]?.text || '').trim();
      if (!title || title.length > 120) continue;
      const key = String(card?.id || ctaUrl);
      if (seen.has(key)) continue;
      seen.add(key);
      const cert = String(text[1]?.components?.[0]?.text || '').trim();
      const langs = String(text[2]?.components?.[0]?.text || '').trim();
      out.push({
        title,
        certification: /^[Uu][A-Gg]?([A-Za-z0-9+]{0,4})$|^A$/.test(cert) ? cert : null,
        languages: langs && langs.length <= 120 ? langs : null,
        poster: String(card?.image?.url || '') || null,
        pageUrl: ctaUrl,
        eventCode: bmsBookingCode(ctaUrl),
      });
    }
  }
  return out;
}

/** Parse the upcoming-discovery payload into UpcomingMovie rows. Strict: only BMS movie-page cards, never promo cards. */
export function parseUpcomingCards(payload: any, region: BmsRegion): UpcomingMovie[] {
  const out: UpcomingMovie[] = [];
  const seen = new Set<string>();
  for (const L of payload?.listings || []) {
    for (const card of L?.cards || []) {
      const ctaUrl: string = String(card?.ctaUrl || '');
      if (!ctaUrl.startsWith('https://in.bookmyshow.com/movies/')) continue; // promo/explore cards are not upcoming movies
      const text: any[] = Array.isArray(card?.text) ? card.text : [];
      const title = String(text[0]?.components?.[0]?.text || '').trim();
      if (!title || title.length > 120) continue;
      const key = String(card?.id || ctaUrl);
      if (seen.has(key)) continue;
      seen.add(key);
      const poster = String(card?.image?.url || '');
      const likesRaw = String(text[2]?.components?.map((x: any) => x?.text || '').join('') || '').replace(/\s+/g, ' ').trim();
      out.push({
        title,
        genres: String(text[1]?.components?.[0]?.text || '') || null,
        likes: likesRaw.replace(/^\s*/, '') || null,
        releaseDate: bmsPosterReleaseDate(poster),
        poster: poster || null,
        pageUrl: ctaUrl,
        eventCode: String(card?.id || '') || null,
      });
    }
  }
  return out.slice(0, 20);
}
