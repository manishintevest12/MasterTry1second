/**
 * District / TicketNew public consumer gateway client — movies vertical.
 *
 * Both www.district.in and www.ticketnew.com expose the same "gw" consumer mesh
 * (TicketNew is on the merged District/Paytm movies platform). The web app talks
 * to it with a self-generated guest token header — no login, no signing:
 *
 *   x-guest-token: `<ms>_<random18digits>_<random10>`   api_source: district
 *
 * Verified live (Oct 2026, curl_cffi chrome):
 *   GET /gw/consumer/movies/v3/cinemas?city=<slug>            -> data.cinemas[] {id,name,address,cityId}
 *   GET /gw/consumer/movies/v3/cinema?meta=1&reqData=1&cinemaId=<int>
 *        -> pageData.sessions[] {sid, mid, showTime, areas[{label, price, sAvail}]}
 *        -> meta.movies[]  {id(=mid), name, censor, duration, grn}
 *        -> meta.groupedMovies[] {label, contentId, totalSessionCount}
 *
 * Verified live (30 Nov 2026) — the MOVIE-level endpoints the web bundle itself calls:
 *   GET /gw/consumer/movies/v3/movies?city=<slug>
 *        -> data.movies[] {id(=mid), frmtId, name, contentId, appImgPath, censor, duration, grn[], totalSessionCount}
 *   GET /gw/consumer/movies/v1/movie/sessions?legacy_response_version=v3&meta=1&reqData=1
 *       &city=<slug>&movieCode=<frmtId>
 *        -> pageData.sessions{ <cinemaId>: [ {sid, mid, fid, showTime, closeTime, avail,
 *                                             areas[{label, price, sAvail}]} ] }
 *        -> meta.cinemas[] {id, name}
 *   The movie-level call returns EVERY cinema in the city in ONE round-trip. The older
 *   /v3/cinema?cinemaId= endpoint drifted and now answers amenities with no pageData.sessions,
 *   which is why movie cards fell back to "Price on site".
 *   GET /gw/consumer/movies/v1/content/critique?content_id=<int>
 *        -> {reviews[{text, reviewer, dwh_source.name}], ratings[{value, rated_by, dwh_source.rating_base}]}
 *
 * Sessions carry REAL seat prices (area-level, the same prices the seat-selection
 * flow charges). Everything here is acquisition-only data; the deeplink policy is
 * unchanged (offer links to the price-owning platform's own web page).
 */
import { randomBytes } from 'node:crypto';
import { cffiFetch } from '../../common/curlCffiFetch';
import { rememberSeatCity } from '../../movies/seatCityIndex';

export type GwHost = 'district' | 'ticketnew';

export const GW_HOSTS: Record<GwHost, string> = {
  district: 'https://www.district.in',
  ticketnew: 'https://www.ticketnew.com',
};

/** District/TicketNew city slug: "New Delhi" -> "new-delhi". */
/** '2026-10-29T17:15' (gateway stamp, UTC) -> the platform's own '10:45 PM'. Clock strings pass through. */
function istClock(stamp: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(stamp || '');
  if (!m) return '';
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const ist = new Date(utcMs + (5 * 60 + 30) * 60_000);
  let h = ist.getUTCHours();
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${min} ${ap}`;
}

export function gwCitySlug(city: string | undefined): string {
  return (city || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Self-generated guest token, same shape the web bundle mints client-side. */
export function gwGuestToken(): string {
  const rnd = (n: number, alphabet: string) =>
    Array.from({ length: n }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  const digits18 = String(Math.floor(Math.random() * 1e18)).padStart(18, '0');
  return `${Date.now()}_${digits18}_${rnd(10, '0123456789abcdefghijklmnopqrstuvwxyz')}`;
}

export function gwHeaders(host: GwHost): Record<string, string> {
  // NOTE: no Origin header — the gateway CORS-rejects cross-origin-looking server calls.
  return {
    Accept: 'application/json',
    Referer: `${GW_HOSTS[host]}/movies`,
    'api_source': 'district',
    'x-app-type': 'ed_web',
    'x-guest-token': gwGuestToken(),
  };
}

/** GET a gw endpoint and parse JSON. Returns null on any non-200/parse failure (honest skip). */
export async function gwJson(host: GwHost, path: string, timeoutMs = 12_000): Promise<any | null> {
  try {
    const res = await cffiFetch(`${GW_HOSTS[host]}${path}`, { headers: gwHeaders(host), timeoutMs });
    if (res.status !== 200) return null;
    return JSON.parse(res.body);
  } catch {
    return null;
  }
}

export interface GwCinema {
  id: number;
  name: string;
}

/** Cinemas for a city slug. Honest empty array when the gateway declines. */
export async function gwCityCinemas(host: GwHost, citySlug: string, timeoutMs = 12_000): Promise<GwCinema[]> {
  if (!citySlug) return [];
  const d = await gwJson(host, `/gw/consumer/movies/v3/cinemas?city=${encodeURIComponent(citySlug)}`, timeoutMs);
  const cinemas: any[] = d?.data?.cinemas || d?.cinemas || [];
  const out: GwCinema[] = [];
  for (const c of cinemas) {
    const id = Number(c?.id);
    const name = String(c?.name || '').trim();
    if (Number.isInteger(id) && name) out.push({ id, name });
  }
  return out;
}

export interface GwAreaPrice {
  label: string;
  price: number;
  avail: number;
}

export interface GwShowtime {
  /** gw cinema id — enables a venue-level deeplink (TicketNew verified live 27 Oct) */
  cinemaId?: number;
  /** show time exactly as the platform states it, e.g. '12:30 PM' — never reformatted/invented */
  time: string;
  theatre: string;
  /** seat-class prices for THIS show (areas are seat classes: Classic/Prime/Recliner...) */
  areas: GwAreaPrice[];
  /**
   * Session identifiers (owner 28 Oct: the movie CTA must open THAT show's seat map, not the
   * cinema list). All four are published by this same endpoint and are exactly what the
   * platforms' own seat-layout link is built from — see server/affiliate/movieSeatLink.ts.
   */
  sid?: string;
  mid?: string;
  fid?: string;
  contentId?: number | null;
  /** Show start exactly as the platform states it, `YYYY-MM-DDTHH:mm` in IST. */
  showTime?: string;
  /**
   * When this show stops selling seats (`closeTime`, same shape). 29 Oct: the exit resolver
   * picked "the earliest show that has not started", which is exactly the show whose counter
   * had just shut - that is why users landed on "Sorry! Booking is now closed".
   */
  closeTime?: string;
  /** Seats still free across the priced areas; 0 means sold out, so the seat map is pointless. */
  avail?: number;
}

/**
 * Theatre-level row for the movie card's theatre table (owner 30 Nov 2026: "data pura real
 * time chahiye"). One row per cinema, with the REAL cheapest and dearest seat class that
 * cinema charges for this film today — the numbers a user compares halls by.
 */
export interface GwTheatreRow {
  theatre: string;
  cinemaId?: number;
  from: number;
  to: number;
  shows: number;
  /** seat classes this cinema sells for this film (label + live price) */
  areas: GwAreaPrice[];
  /** the cinema's next few showtimes, exactly as the platform states them */
  times: string[];
  /** seats still free across its priced classes today */
  avail?: number;
  /**
   * This cinema's cheapest PRICED show, kept so the row itself can be a deeplink
   * (owner 30 Nov 2026: "make sure everything is deeplink"). sid/mid/fid/cid is exactly what
   * movieSeatLink() needs to open that cinema's own seat map, so tapping a theatre row lands on
   * the hall the user just read a price for — not on a generic listing.
   */
  link?: { sid?: string; mid?: string; fid?: string; contentId?: string | number; time?: string; price?: number };
}

export interface GwMovieAgg {
  /** movie ids (mids) that carry this title in the fetched cinema sessions */
  mids: Set<string>;
  title: string;
  minPrice: number;
  maxPrice: number;
  showCount: number;
  theatres: string[];
  /** per-show time + seat-class prices (owner 22 Oct: time and seat-wise pricing on movie cards) */
  shows: GwShowtime[];
  /** one row per cinema, cheapest-first — what the theatre table renders */
  theatreRows: GwTheatreRow[];
  contentId: number | null;
  posterUrl: string | null;
  censor: string | null;
  durationMin: number | null;
  genres: string | null;
}

export interface GwMovieLite {
  /** gateway movie id (mid) */
  mid: string;
  /** the `movieCode` the sessions endpoint expects */
  frmtId: string;
  name: string;
  contentId: number | null;
  posterUrl: string | null;
  censor: string | null;
  durationMin: number | null;
  genres: string | null;
  sessionCount: number;
}

/** Every movie listed in a city (one round-trip). Honest empty array when the gateway declines. */
export async function gwCityMovies(host: GwHost, citySlug: string, timeoutMs = 12_000): Promise<GwMovieLite[]> {
  if (!citySlug) return [];
  const d = await gwJson(host, `/gw/consumer/movies/v3/movies?city=${encodeURIComponent(citySlug)}`, timeoutMs);
  const list: any[] = d?.data?.movies || d?.movies || [];
  const out: GwMovieLite[] = [];
  for (const m of list) {
    const frmtId = String(m?.frmtId || '').trim();
    const name = String(m?.name || '').trim();
    if (!frmtId || !name) continue;
    out.push({
      mid: String(m?.id || '').trim(),
      frmtId,
      name,
      contentId: Number(m?.contentId) || null,
      posterUrl: String(m?.appImgPath || '') || null,
      censor: m?.censor ? String(m.censor) : null,
      durationMin: Number(m?.duration) || null,
      genres: Array.isArray(m?.grn) ? m.grn.join(', ') : null,
      sessionCount: Number(m?.totalSessionCount) || 0,
    });
  }
  return out;
}

export interface GwMovieSessionFeed {
  /** cinema id -> display name (meta.cinemas) */
  cinemas: Map<number, string>;
  /** every show of this movie across every cinema in the city */
  shows: any[];
}

/**
 * ALL showtimes + REAL seat prices for one movie in one city, in a SINGLE round-trip.
 * This is the call the District/TicketNew web bundle makes for its own movie page.
 */
export async function gwMovieSessions(
  host: GwHost,
  citySlug: string,
  movieCode: string,
  timeoutMs = 12_000,
): Promise<GwMovieSessionFeed | null> {
  if (!citySlug || !movieCode) return null;
  const path =
    '/gw/consumer/movies/v1/movie/sessions?legacy_response_version=v3&meta=1&reqData=1' +
    `&city=${encodeURIComponent(citySlug)}&movieCode=${encodeURIComponent(movieCode)}`;
  const d = await gwJson(host, path, timeoutMs);
  if (!d) return null;
  const cinemas = new Map<number, string>();
  for (const c of d?.meta?.cinemas || []) {
    const id = Number(c?.id);
    const name = String(c?.name || '').trim();
    if (Number.isInteger(id) && name) cinemas.set(id, name);
  }
  const grouped = d?.pageData?.sessions;
  const shows: any[] = [];
  if (Array.isArray(grouped)) {
    for (const ss of grouped) shows.push(ss);
  } else if (grouped && typeof grouped === 'object') {
    // pageData.sessions is keyed by cinema id; the key is the venue, the show's own `cid` is not.
    for (const [cid, arr] of Object.entries(grouped as Record<string, any>)) {
      const cinemaId = Number(cid);
      if (!Number.isInteger(cinemaId) || !Array.isArray(arr)) continue;
      for (const ss of arr) shows.push({ ...ss, __cinemaId: cinemaId });
    }
  }
  if (!shows.length) return null;
  return { cinemas, shows };
}

/** One GwMovieAgg from a movie-level feed: all cinemas, all shows, real seat prices. */
export function gwAggFromFeed(citySlug: string, movie: GwMovieLite, feed: GwMovieSessionFeed): GwMovieAgg | null {
  const rows = new Map<string, GwTheatreRow>();
  const agg: GwMovieAgg = {
    mids: new Set(),
    title: movie.name,
    minPrice: Infinity,
    maxPrice: 0,
    showCount: 0,
    theatres: [],
    shows: [],
    theatreRows: [],
    contentId: movie.contentId,
    posterUrl: movie.posterUrl,
    censor: movie.censor,
    durationMin: movie.durationMin,
    genres: movie.genres,
  };
  for (const ss of feed.shows) {
    const cinemaId = Number(ss?.__cinemaId ?? ss?.cid);
    const theatre = feed.cinemas.get(cinemaId) || '';
    if (!theatre) continue;
    const areas: GwAreaPrice[] = [];
    for (const a of ss?.areas || []) {
      const price = Number(a?.price);
      if (!Number.isFinite(price) || price <= 0) continue; // fixed-price areas only, never invent
      areas.push({ label: String(a?.label || ''), price, avail: Number(a?.sAvail) || 0 });
    }
    if (!areas.length) continue;
    const mid = String(ss?.mid || movie.mid || '');
    if (mid) agg.mids.add(mid);
    agg.showCount += 1;
    if (!agg.theatres.includes(theatre)) agg.theatres.push(theatre);
    for (const a of areas) {
      agg.minPrice = Math.min(agg.minPrice, a.price);
      agg.maxPrice = Math.max(agg.maxPrice, a.price);
    }
    // Theatre-level row: this cinema's own cheapest/dearest class for this film today.
    {
      let row = rows.get(theatre);
      if (!row) {
        row = { theatre, cinemaId: Number.isInteger(cinemaId) ? cinemaId : undefined, from: Infinity, to: 0, shows: 0, areas: [], times: [], avail: 0 };
        rows.set(theatre, row);
      }
      row.shows += 1;
      for (const a of areas) {
        row.from = Math.min(row.from, a.price);
        row.to = Math.max(row.to, a.price);
        if (row.areas.length < 6 && !row.areas.some((x) => x.label === a.label && x.price === a.price)) row.areas.push(a);
      }
      if (row.avail != null && Number.isFinite(Number(ss?.avail))) row.avail += Number(ss.avail);
      const clock = istClock(String(ss?.showTime || ss?.showtime || '')) || String(ss?.showTime || '').trim();
      if (clock && row.times.length < 8 && !row.times.includes(clock)) row.times.push(clock);
      // Remember the hall's cheapest priced show so the row can carry a real seat deeplink.
      const rowMin = areas.length ? Math.min(...areas.map((a) => a.price)) : Infinity;
      if (Number.isFinite(rowMin) && rowMin < (row.link?.price ?? Infinity)) {
        row.link = {
          sid: ss?.sid != null ? String(ss.sid) : undefined,
          mid: mid || undefined,
          fid: ss?.fid ? String(ss.fid).toLowerCase() : undefined,
          contentId: movie.contentId ?? undefined,
          time: clock || undefined,
          price: rowMin,
        };
      }
    }
    // per-show time + seat-class prices (cap 24 shows: a city's full day, not a sample)
    if (agg.shows.length < 24) {
      const t = String(ss?.showTime || ss?.showtime || '').trim();
      if (t) {
        rememberSeatCity(citySlug, ss?.fid ? String(ss.fid) : null, cinemaId);
        agg.shows.push({
          time: istClock(t) || t,
          theatre,
          cinemaId,
          areas: areas.slice(0, 4),
          sid: ss?.sid != null ? String(ss.sid) : undefined,
          mid: mid || undefined,
          fid: ss?.fid ? String(ss.fid).toLowerCase() : undefined,
          contentId: movie.contentId,
          showTime: ss?.showTime ? String(ss.showTime) : undefined,
          closeTime: ss?.closeTime ? String(ss.closeTime) : undefined,
          avail: Number.isFinite(Number(ss?.avail)) ? Number(ss.avail) : undefined,
        });
      }
    }
  }
  if (!agg.showCount || !Number.isFinite(agg.minPrice)) return null;
  agg.theatreRows = [...rows.values()]
    .filter((r) => Number.isFinite(r.from) && r.to >= r.from)
    .sort((a, b) => a.from - b.from || a.theatre.localeCompare(b.theatre));
  return agg;
}

/**
 * Build the theatre table from a movie's SHOW list.
 *
 * Belt and braces for the case seen live on 30 Nov: a card arrived with 24 real showtimes
 * (theatre + cinemaId + seat-class prices) but no `theatreRows`, because the aggregate had been
 * produced by a path that predates the table. Whenever shows exist, the hall table and its
 * deeplinks can be derived from them, so the UI never silently loses the comparison.
 *
 * Rows without a priced class are dropped; the row keeps the cheapest priced show's ids so it
 * can open that hall's seat map.
 */
export function theatreRowsFromShows(shows: GwShowtime[]): GwTheatreRow[] {
  const rows = new Map<string, GwTheatreRow>();
  for (const sh of shows || []) {
    const theatre = String(sh?.theatre || '').trim();
    if (!theatre) continue;
    const areas = (sh.areas || []).filter((a) => Number.isFinite(a?.price) && a.price > 0);
    if (!areas.length) continue;
    let row = rows.get(theatre);
    if (!row) {
      row = {
        theatre,
        cinemaId: Number.isInteger(Number(sh.cinemaId)) ? Number(sh.cinemaId) : undefined,
        from: Infinity,
        to: 0,
        shows: 0,
        areas: [],
        times: [],
        avail: 0,
      };
      rows.set(theatre, row);
    }
    row.shows += 1;
    for (const a of areas) {
      row.from = Math.min(row.from, a.price);
      row.to = Math.max(row.to, a.price);
      if (row.areas.length < 6 && !row.areas.some((x) => x.label === a.label && x.price === a.price)) row.areas.push(a);
    }
    if (row.avail != null && Number.isFinite(Number(sh.avail))) row.avail += Number(sh.avail);
    const clock = String(sh.time || '').trim();
    if (clock && row.times.length < 8 && !row.times.includes(clock)) row.times.push(clock);
    const rowMin = Math.min(...areas.map((a) => a.price));
    if (rowMin < (row.link?.price ?? Infinity)) {
      row.link = {
        sid: sh.sid,
        mid: sh.mid,
        fid: sh.fid,
        contentId: sh.contentId ?? undefined,
        time: clock || undefined,
        price: rowMin,
      };
    }
  }
  return [...rows.values()]
    .filter((r) => Number.isFinite(r.from) && r.to >= r.from)
    .sort((a, b) => a.from - b.from || a.theatre.localeCompare(b.theatre));
}

/**
 * Titles in a city's listing that really ARE the queried film: every query token present, or
 * every title token present (so "Namit Malhotra's Ramayana" finds the plain "Ramayana" card),
 * and sequel numbers must agree exactly ("Drishyam" never borrows "Drishyam 2").
 */
export function movieTitleMatches(movies: GwMovieLite[], query: string): GwMovieLite[] {
  const toks = (t: string) =>
    t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((x) => x.length > 1 || /^\d+$/.test(x));
  const nums = (t: string[]) => t.filter((x) => /^\d+$/.test(x)).join(',');
  const want = toks(query || '');
  if (!want.length) return [];
  const out: GwMovieLite[] = [];
  for (const m of movies) {
    const have = toks(m.name);
    if (!have.length) continue;
    if (nums(want) !== nums(have)) continue;
    const wantInHave = want.every((x) => have.includes(x));
    const haveInWant = have.every((x) => want.includes(x));
    if (wantInHave || haveInWant) out.push(m);
  }
  return out.sort((a, b) => b.sessionCount - a.sessionCount);
}

/**
 * Aggregate REAL seat prices + theatre names for a city.
 *
 * Fast path (30 Nov 2026): one round-trip per MOVIE returns every cinema in the city with
 * real seat prices, so a city no longer needs one call per cinema (which also capped coverage
 * at the first N halls and was the reason most cards showed "Price on site"). `maxCinemas` is
 * kept as the caller-facing budget and now caps MOVIES, busiest titles first.
 * Fallback: the original per-cinema walk, kept for the day the movie endpoint moves again.
 */
export async function gwCityMovieAggregates(
  host: GwHost,
  citySlug: string,
  maxCinemas = 10,
  timeoutMs = 12_000,
  /**
   * Optional title filter (owner 30 Nov 2026: "data pura real time chahiye").
   *
   * Walking EVERY movie in a city costs one sessions round-trip per title — Mumbai has 28
   * and that measured 5.4s, which cannot fit a 2-second answer. A search only ever needs the
   * film it asked for, so when a title is supplied only the matching titles are fetched:
   * one listing call plus one sessions call, ~600ms, still every cinema in the city.
   */
  query?: string,
): Promise<Map<string, GwMovieAgg>> {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const byTitle = new Map<string, GwMovieAgg>();
  const movies = await gwCityMovies(host, citySlug, timeoutMs).catch(() => [] as GwMovieLite[]);
  if (movies.length) {
    const wanted = query ? movieTitleMatches(movies, query) : [];
    // A title that is not playing in this city has no fare here. Say so at once instead of
    // walking all 28 other films for nothing (that walk measured 5.4s in Mumbai).
    if (query && !wanted.length) return new Map<string, GwMovieAgg>();
    const budget = wanted.length ? wanted.length : Math.max(16, maxCinemas);
    const queue = (wanted.length ? wanted : [...movies].sort((a, b) => b.sessionCount - a.sessionCount))
      .slice(0, budget);
    const CONCURRENCY = 8;
    const feeds: Array<{ movie: GwMovieLite; feed: GwMovieSessionFeed }> = [];
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        const movie = queue.shift()!;
        const feed = await gwMovieSessions(host, citySlug, movie.frmtId, timeoutMs).catch(() => null);
        if (feed) feeds.push({ movie, feed });
      }
    }));
    for (const { movie, feed } of feeds) {
      const agg = gwAggFromFeed(citySlug, movie, feed);
      if (!agg) continue;
      const key = norm(agg.title);
      if (key) byTitle.set(key, agg);
    }
    if (byTitle.size) return byTitle;
  }
  return gwCityMovieAggregatesLegacy(host, citySlug, maxCinemas, timeoutMs);
}

/**
 * Aggregate REAL seat prices + theatre names for a city: fetch the cinema list, then the
 * sessions of up to `maxCinemas` cinemas (each session's areas carry the live seat prices),
 * and group by movie title.
 */
async function gwCityMovieAggregatesLegacy(
  host: GwHost,
  citySlug: string,
  maxCinemas = 10,
  timeoutMs = 12_000,
): Promise<Map<string, GwMovieAgg>> {
  const byTitle = new Map<string, GwMovieAgg>();
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const cinemas = await gwCityCinemas(host, citySlug, timeoutMs);
  // Cinemas are independent, so they are walked CONCURRENTLY (bounded). A cold city used to
  // cost one round-trip per cinema, which could never fit a 3s answer; now the whole city
  // lands in about one round-trip.
  const walkOne = async (cinema: { id: string | number; name: string }) => ({
    cinema,
    d: await gwJson(host, `/gw/consumer/movies/v3/cinema?meta=1&reqData=1&cinemaId=${cinema.id}`, timeoutMs).catch(() => null),
  });
  const walked: Array<{ cinema: any; d: any }> = [];
  const queue = cinemas.slice(0, maxCinemas);
  const CONCURRENCY = 6;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (queue.length) {
      const next = queue.shift()!;
      walked.push(await walkOne(next as any));
    }
  }));
  for (const { cinema, d } of walked) {
    if (!d) continue;
    const meta = d?.meta || {};
    const moviesMeta: any[] = meta.movies || [];
    const grouped: any[] = meta.groupedMovies || [];
    const titleByMid = new Map<string, string>();
    for (const mv of moviesMeta) titleByMid.set(String(mv?.id || ''), String(mv?.name || '').trim());
    const contentByTitle = new Map<string, number>();
    for (const g of grouped) {
      const lbl = norm(String(g?.label || ''));
      if (lbl && Number(g?.contentId)) contentByTitle.set(lbl, Number(g.contentId));
    }
    const posterByMid = new Map<string, string>();
    for (const mv of moviesMeta) posterByMid.set(String(mv?.id || ''), String(mv?.appImgPath || '') || '');
    const sessions: any[] = d?.pageData?.sessions || d?.pageData?.showtimes || [];
    for (const ss of sessions) {
      const mid = String(ss?.mid || '');
      const title = titleByMid.get(mid) || '';
      if (!title) continue;
      const key = norm(title);
      if (!key) continue;
      const areas: GwAreaPrice[] = [];
      for (const a of ss?.areas || []) {
        const price = Number(a?.price);
        if (!Number.isFinite(price) || price <= 0) continue; // fixed-price areas only, never invent
        areas.push({ label: String(a?.label || ''), price, avail: Number(a?.sAvail) || 0 });
      }
      if (!areas.length) continue;
      let agg = byTitle.get(key);
      if (!agg) {
        agg = {
          mids: new Set(),
          title,
          minPrice: Infinity,
          maxPrice: 0,
          showCount: 0,
          theatres: [],
          shows: [],
          theatreRows: [], // legacy per-cinema walk: no theatre table, prices still real
          contentId: null,
          posterUrl: null,
          censor: null,
          durationMin: null,
          genres: null,
        };
        byTitle.set(key, agg);
      }
      agg.mids.add(mid);
      agg.showCount += 1;
      if (!agg.theatres.includes(cinema.name)) agg.theatres.push(cinema.name);
      // THEATRE TABLE on the legacy path too (owner 30 Nov 2026). The movie-level endpoint is
      // the fast path, but when the city listing declines this per-cinema walk is what prices
      // the city — and it used to publish `theatreRows: []`, so the hall table and its
      // deeplinks silently vanished exactly when the fallback ran. Same rule as the fast path:
      // one row per cinema, its own cheapest/dearest class, and the ids of its cheapest priced
      // show so the row itself can open that hall's seat map.
      {
        let row = agg.theatreRows.find((r) => r.theatre === cinema.name);
        if (!row) {
          const cid = Number(cinema.id);
          row = {
            theatre: cinema.name,
            cinemaId: Number.isInteger(cid) ? cid : undefined,
            from: Infinity,
            to: 0,
            shows: 0,
            areas: [],
            times: [],
            avail: 0,
          };
          agg.theatreRows.push(row);
        }
        row.shows += 1;
        for (const a of areas) {
          row.from = Math.min(row.from, a.price);
          row.to = Math.max(row.to, a.price);
          if (row.areas.length < 6 && !row.areas.some((x) => x.label === a.label && x.price === a.price)) row.areas.push(a);
        }
        if (row.avail != null && Number.isFinite(Number(ss?.avail))) row.avail += Number(ss.avail);
        const clock = istClock(String(ss?.showTime || ss?.showtime || '')) || String(ss?.showTime || '').trim();
        if (clock && row.times.length < 8 && !row.times.includes(clock)) row.times.push(clock);
        const rowMin = Math.min(...areas.map((a) => a.price));
        if (rowMin < (row.link?.price ?? Infinity)) {
          row.link = {
            sid: ss?.sid != null ? String(ss.sid) : undefined,
            mid: mid ? String(mid) : undefined,
            fid: ss?.fid ? String(ss.fid).toLowerCase() : undefined,
            contentId: contentByTitle.get(key) ?? undefined,
            time: clock || undefined,
            price: rowMin,
          };
        }
      }
      // per-show time + seat-class prices (cap 24 shows, earliest first per source order)
      if (agg.shows.length < 24) {
        const t = String(ss?.showTime || ss?.showtime || '').trim();
        // The gateway stamps sessions in UTC (`2026-10-29T17:15` = District's own 10:45 PM),
        // so the card must show the IST clock time, never the raw stamp (owner sees 5:30-early
        // times otherwise).
        const tDisplay = istClock(t) || t;
        if (t) {
          // Stamp fid/cinema -> city so a CLICK can re-resolve this show's seat session for
          // today without being told the city (District's seat URL does not carry it).
          rememberSeatCity(citySlug, ss?.fid ? String(ss.fid) : null, cinema.id);
          agg.shows.push({
            time: tDisplay,
            theatre: cinema.name,
            cinemaId: cinema.id,
            areas: areas.slice(0, 4),
            sid: ss?.sid != null ? String(ss.sid) : undefined,
            mid: mid ? String(mid) : undefined,
            fid: ss?.fid ? String(ss.fid).toLowerCase() : undefined,
            contentId: contentByTitle.get(key) ?? null,
            showTime: ss?.showTime ? String(ss.showTime) : undefined,
            closeTime: ss?.closeTime ? String(ss.closeTime) : undefined,
            avail: Number.isFinite(Number(ss?.avail)) ? Number(ss?.avail) : undefined,
          });
        }
      }
      const contentId = contentByTitle.get(key);
      if (contentId && !agg.contentId) agg.contentId = contentId;
      const mvMeta = moviesMeta.find((mv) => String(mv?.id) === mid);
      if (mvMeta) {
        agg.posterUrl = agg.posterUrl || (String(mvMeta?.appImgPath || '') || null);
        agg.censor = agg.censor || (mvMeta?.censor ? String(mvMeta.censor) : null);
        agg.durationMin = agg.durationMin || (Number(mvMeta?.duration) || null);
        agg.genres = agg.genres || (Array.isArray(mvMeta?.grn) ? mvMeta.grn.join(', ') : null);
      }
      for (const a of areas) {
        agg.minPrice = Math.min(agg.minPrice, a.price);
        agg.maxPrice = Math.max(agg.maxPrice, a.price);
      }
    }
  }
  // Cheapest hall first, and never a row without a real fare.
  for (const agg of byTitle.values()) {
    agg.theatreRows = agg.theatreRows
      .filter((r) => Number.isFinite(r.from) && r.to >= r.from)
      .sort((a, b) => a.from - b.from || a.theatre.localeCompare(b.theatre));
  }
  return byTitle;
}

/** Strict-ish title match against an aggregate key (all query tokens present, order-free). */
export function gwMatch(agg: GwMovieAgg, title: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const toks = norm(title).split(' ').filter((t) => t.length > 1);
  if (!toks.length) return false;
  const hay = norm(agg.title);
  return toks.every((t) => hay.includes(t));
}

export interface GwCritique {
  reviews: Array<{ text: string; reviewer: string | null; source: string | null }>;
  ratings: Array<{ value: string; ratedBy: string; base: number | null }>;
}

/** Critic reviews + ratings for a District/TicketNew content id (e.g. groupedMovies.contentId). */
export async function gwCritique(host: GwHost, contentId: number, timeoutMs = 12_000): Promise<GwCritique | null> {
  if (!Number.isInteger(contentId) || contentId <= 0) return null;
  const d = await gwJson(host, `/gw/consumer/movies/v1/content/critique?content_id=${contentId}`, timeoutMs);
  if (!d) return null;
  const out: GwCritique = { reviews: [], ratings: [] };
  for (const r of d?.reviews || []) {
    const text = String(r?.text || '').trim();
    if (!text) continue;
    out.reviews.push({
      text: text.slice(0, 600),
      reviewer: r?.reviewer ? String(r.reviewer) : null,
      source: r?.dwh_source?.name ? String(r.dwh_source.name) : null,
    });
  }
  for (const rr of d?.ratings || []) {
    const value = String(rr?.value || '').trim();
    if (!value) continue;
    out.ratings.push({
      value,
      ratedBy: rr?.rated_by ? String(rr.rated_by) : (rr?.dwh_source?.name ? String(rr.dwh_source.name) : 'Critics'),
      base: Number(rr?.dwh_source?.rating_base) || null,
    });
  }
  return out.reviews.length || out.ratings.length ? out : null;
}

/** Extract a YouTube trailer URL from a District movie page body (SSR-embedded). */
export function extractTrailerUrl(body: string): string | null {
  const re = /https:\/\/www\.youtube\.com\/(?:embed\/|watch\?v=|live\/)([\w-]{6,20})/g;
  let m: RegExpExecArray | null;
  const skip = /trailer-page|\/channel|\/embed\/videoseries/i;
  while ((m = re.exec(body)) !== null) {
    const win = body.slice(Math.max(0, m.index - 80), m.index + 120);
    if (skip.test(win)) continue;
    if (/trailer|promo|teaser/i.test(win)) return `https://www.youtube.com/watch?v=${m[1]}`;
  }
  return null;
}
