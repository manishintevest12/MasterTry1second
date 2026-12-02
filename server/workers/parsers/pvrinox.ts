/**
 * PVR INOX (pvrinox.com) — movies vertical: the chain's OWN site, city + cinema + show fares.
 *
 * OWNER 2 Dec 2026 ("pvr and Cinepolis dono fix kro"): the PVR INOX source had been parked as a
 * stub that only probed the edge ("gate unexpectedly open — parsing work needed"), so the biggest
 * Indian multiplex chain contributed nothing to a movie card. Its site is a Next.js app whose data
 * is served by PUBLIC, cookie-free JSON routes (no login, no signing, no token). Read out of the
 * live bundle and verified against the origin (2 Dec 2026, city Indore = 21):
 *
 *   GET /api/get-city-list                       -> data.popularCities[] + data.cities[]
 *        {cityId, cityName, latitude, longitude, cinemaCount, hasSubCities, subCities[]}
 *   GET /api/cinema-list?cityId=&city=&lat=&long=&listingType=LIST_VIEW
 *        -> data[] {theatreId, theatreName, address1..3, cityName, latitude, longitude, distance}
 *        (listingType is REQUIRED: LIST_VIEW | MAP_VIEW; lat/long are REQUIRED numbers)
 *   GET /api/movies-listing?city=<cityId>&cinemaId=<theatreId>
 *        -> data.movieList[] {movieId, filmCommonName, filmId, languages, formats, prices[],
 *           trailerUrl1, commonImgVert, shows[{shows[{date,time,endTime,theatreId,filmId,
 *           movieId,bookingId,screenId,prices[],classDetails[{showClass,showClassName,
 *           price,balance}]}]}]}
 *        `cinemaId` must be the NUMERIC theatreId (the API answers a validation error otherwise),
 *        which is why the cinema list is fetched first.
 *   GET /api/now-showing?city=<cityId>            -> data.movies[] (city-wide, no fares)
 *
 * The show rows carry REAL seat-class prices (the same numbers the seat-selection flow charges)
 * and a bookingId per show, so a card can print the hall-level fare and open the film's own
 * showtime list on pvrinox.com. Verified deeplink (2 Dec 2026, HTTP 200 + real page title):
 *   https://www.pvrinox.com/moviesessions/<city-slug>/<film-slug>/<movieId>
 *
 * Everything here is acquisition-only data; the deeplink policy is unchanged (the offer opens the
 * price-owning platform's own web page).
 */
import type { RawSourceItem, SourceConfig } from '../../types';
import { newRawItem } from '../../sources/contract';
import { matchesQuery } from './bookmyshow';
import { cityVariants, slugOf } from '../../common/cityAlias';

export const PVR_BASE = 'https://www.pvrinox.com';
export const PVR_SELLER = 'PVR INOX';

export const PVR_API = {
  cities: `${PVR_BASE}/api/get-city-list`,
  cinemas: `${PVR_BASE}/api/cinema-list`,
  listing: `${PVR_BASE}/api/movies-listing`,
  nowShowing: `${PVR_BASE}/api/now-showing`,
} as const;

/** Headers the site's own bundle sends; no cookies or tokens are needed. */
export const PVR_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  Referer: `${PVR_BASE}/`,
  'Accept-Language': 'en-IN,en;q=0.9',
};

export interface PvrCity {
  cityId: number;
  cityName: string;
  latitude?: number;
  longitude?: number;
  cinemaCount?: number;
}

export interface PvrCinema {
  theatreId: number;
  theatreName: string;
  address?: string;
  cityName?: string;
  distance?: number;
}

export interface PvrArea {
  label: string;
  price: number;
  seats?: number;
}

export interface PvrShow {
  theatre: string;
  cinemaId: number;
  time: string;
  /** every seat class this show sells, cheapest first */
  areas: PvrArea[];
  /** the show's own lowest fare */
  from: number;
  /** the show's own highest fare */
  to: number;
  bookingId?: number;
  screenId?: number;
}

export interface PvrFilm {
  movieId: number;
  title: string;
  shows: PvrShow[];
  languages: string[];
  poster: string | null;
  trailer: string | null;
}

const num = (v: any): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** The API wraps everything in `data`, and some routes wrap it twice. */
function unwrap(json: any): any {
  let d = json?.data ?? json;
  if (d && typeof d === 'object' && 'data' in d) d = d.data;
  return d;
}

/**
 * PVR INOX publishes titles in SCREAMING CASE ("YEH PREM MOL LIYA"). A card is shared with the
 * other platforms' rows for the same film, so the display title is normalised the way every other
 * source prints it — and only when the whole string is upper case, so mixed-case titles are left
 * exactly as the platform states them.
 */
export function pvrTitle(raw: string): string {
  const t = String(raw || '').trim();
  if (!t || t !== t.toUpperCase()) return t;
  return t
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(Ii|Iii|Iv)\b/g, (m) => m.toUpperCase());
}

/** https://www.pvrinox.com/moviesessions/indore/yeh-prem-mol-liya/37539 (verified 2 Dec 2026). */
export function pvrMovieSessionsUrl(cityName: string, filmName: string, movieId: number | string): string {
  const city = slugOf(cityName || '');
  const film = slugOf(filmName || '');
  const id = String(movieId ?? '').trim();
  if (!city || !film || !id) return '';
  return `${PVR_BASE}/moviesessions/${city}/${film}/${id}`;
}

export function parsePvrCities(json: any): PvrCity[] {
  const d = unwrap(json) || {};
  const rows: any[] = [
    ...(Array.isArray(d.popularCities) ? d.popularCities : []),
    ...(Array.isArray(d.cities) ? d.cities : []),
  ];
  const out: PvrCity[] = [];
  const seen = new Set<number>();
  const push = (r: any) => {
    const id = num(r?.cityId);
    const name = String(r?.cityName || '').trim();
    if (id == null || !name || seen.has(id)) return;
    seen.add(id);
    out.push({
      cityId: id,
      cityName: name,
      latitude: num(r?.latitude) ?? undefined,
      longitude: num(r?.longitude) ?? undefined,
      cinemaCount: num(r?.cinemaCount) ?? undefined,
    });
  };
  for (const r of rows) {
    push(r);
    // A parent city ("Delhi-NCR") carries its children; the child is what the API wants for a
    // user who typed "Noida" or "Faridabad".
    for (const sub of Array.isArray(r?.subCities) ? r.subCities : []) {
      push({ cityId: sub?.CityId ?? sub?.cityId, cityName: sub?.CityName ?? sub?.cityName, latitude: sub?.Latitude, longitude: sub?.Longitude });
    }
  }
  return out;
}

/** The city PVR itself lists for what the user typed (alias-aware: bengaluru = bangalore). */
export function pvrCityFor(cities: PvrCity[], city: string): PvrCity | null {
  if (!cities.length || !String(city || '').trim()) return null;
  const variants = cityVariants(city);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const v of variants) {
    const exact = cities.find((c) => norm(c.cityName) === v);
    if (exact) return exact;
  }
  // "Delhi" -> "Delhi-NCR", "Mumbai" -> "Mumbai" etc.: only a whole-word prefix counts, never a
  // loose substring (a wrong city is worse than an honest empty).
  for (const v of variants) {
    const prefix = cities.find((c) => norm(c.cityName).startsWith(`${v} `) || norm(c.cityName).startsWith(`${v}-`));
    if (prefix) return prefix;
  }
  return null;
}

export function parsePvrCinemas(json: any): PvrCinema[] {
  const d = unwrap(json);
  const rows: any[] = Array.isArray(d) ? d : Array.isArray(d?.cinemas) ? d.cinemas : [];
  const out: PvrCinema[] = [];
  for (const r of rows) {
    const id = num(r?.theatreId);
    const name = String(r?.theatreName || r?.cinemaName || '').trim();
    if (id == null || !name) continue;
    if (String(r?.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;
    out.push({
      theatreId: id,
      theatreName: name,
      address: [r?.address1, r?.address2, r?.address3].filter(Boolean).join(', ') || undefined,
      cityName: String(r?.cityName || r?.finalCity || '').trim() || undefined,
      distance: num(r?.distance) ?? undefined,
    });
  }
  // Nearest first: the card is about the halls a user can actually reach today.
  return out.sort((a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9));
}

/** Seat classes of one show, cheapest first, with the label the platform prints. */
function showAreas(show: any): PvrArea[] {
  const classes: any[] = Array.isArray(show?.classDetails) ? show.classDetails : [];
  const areas: PvrArea[] = [];
  for (const c of classes) {
    const price = num(c?.price);
    if (price == null || price <= 0) continue;
    areas.push({
      label: String(c?.showClassName || c?.showClass || '').trim() || 'Seat',
      price,
      seats: num(c?.balance) ?? undefined,
    });
  }
  if (!areas.length) {
    for (const p of Array.isArray(show?.prices) ? show.prices : []) {
      const price = num(p);
      if (price != null && price > 0) areas.push({ label: 'Seat', price });
    }
  }
  return areas.sort((a, b) => a.price - b.price);
}

/**
 * The searched film inside ONE cinema's listing: its shows, with the hall's real seat fares.
 * `match` is the strict title predicate (query tokens), so a different film is never substituted.
 */
export function pvrFilmInListing(json: any, cinema: PvrCinema, match: (title: string) => boolean): PvrFilm | null {
  const d = unwrap(json) || {};
  const movies: any[] = Array.isArray(d.movieList) ? d.movieList : Array.isArray(d.movies) ? d.movies : [];
  for (const mv of movies) {
    const rawTitle = String(mv?.filmCommonName || mv?.movieName || '').trim();
    if (!rawTitle || !match(rawTitle)) continue;
    const shows: PvrShow[] = [];
    const groups: any[] = Array.isArray(mv?.shows) ? mv.shows : [];
    for (const g of groups) {
      const rows: any[] = Array.isArray(g?.shows) ? g.shows : [];
      for (const s of rows) {
        // Verified on the live payload (2 Dec 2026): 'O' = open for booking, 'C' = closed.
        // A closed show is skipped (its fare is not buyable); any other code is kept, because an
        // unknown flag must not silently delete a show that publishes a real fare.
        const status = String(s?.status || '').toUpperCase();
        if (status === 'C') continue;
        const areas = showAreas(s);
        if (!areas.length) continue;
        shows.push({
          theatre: cinema.theatreName,
          cinemaId: cinema.theatreId,
          time: String(s?.time || '').trim(),
          areas,
          from: areas[0].price,
          to: areas[areas.length - 1].price,
          bookingId: num(s?.bookingId) ?? undefined,
          screenId: num(s?.screenId) ?? undefined,
        });
      }
    }
    if (!shows.length) continue;
    const poster = String(mv?.commonImgVert || mv?.trendingWebImage || mv?.commonImgHorizon || '').trim();
    return {
      movieId: num(mv?.movieId) ?? num(mv?.filmId) ?? 0,
      title: pvrTitle(rawTitle),
      shows,
      languages: Array.isArray(mv?.languages) ? mv.languages.map((x: any) => String(x)) : [],
      poster: poster ? (/^https?:\/\//.test(poster) ? poster : `https://cdn.pvrinox.com/${poster.replace(/^\/+/, '')}`) : null,
      trailer: String(mv?.trailerUrl1 || '').trim() || null,
    };
  }
  return null;
}

export interface PvrFilmAcrossCinemas {
  movieId: number;
  title: string;
  shows: PvrShow[];
  languages: string[];
  poster: string | null;
  trailer: string | null;
  /** cinemas that had this film with a priced show, nearest first */
  cinemas: PvrCinema[];
}

/** Merge the same film found in several cinemas of one city into a single film + show table. */
export function mergePvrFilms(films: Array<{ cinema: PvrCinema; film: PvrFilm }>): PvrFilmAcrossCinemas | null {
  const withFilm = films.filter((f) => f.film && f.film.shows.length);
  if (!withFilm.length) return null;
  const head = withFilm[0].film;
  const shows: PvrShow[] = [];
  const seen = new Set<string>();
  for (const { cinema, film } of withFilm) {
    for (const s of film.shows) {
      const key = `${s.theatre}|${s.time}|${s.from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      shows.push(s);
    }
    void cinema;
  }
  shows.sort((a, b) => a.from - b.from);
  return {
    movieId: head.movieId,
    title: head.title,
    shows,
    languages: head.languages,
    poster: head.poster,
    trailer: head.trailer,
    cinemas: withFilm.map((f) => f.cinema),
  };
}

/** Theatre table rows for the card: one row per cinema, cheapest-first, each with its own link. */
export function pvrTheatreRows(
  film: PvrFilmAcrossCinemas,
  cityName: string,
): Array<{ theatre: string; from: number; to: number; shows: number; times: string[]; url: string }> {
  const byTheatre = new Map<string, { theatre: string; from: number; to: number; shows: number; times: string[] }>();
  for (const s of film.shows) {
    const cur = byTheatre.get(s.theatre);
    if (!cur) {
      byTheatre.set(s.theatre, { theatre: s.theatre, from: s.from, to: s.to, shows: 1, times: s.time ? [s.time] : [] });
      continue;
    }
    cur.from = Math.min(cur.from, s.from);
    cur.to = Math.max(cur.to, s.to);
    cur.shows += 1;
    if (s.time && cur.times.length < 4 && !cur.times.includes(s.time)) cur.times.push(s.time);
  }
  const url = pvrMovieSessionsUrl(cityName, film.title, film.movieId);
  return Array.from(byTheatre.values())
    .sort((a, b) => a.from - b.from)
    .map((r) => ({ ...r, url }));
}

/** One RawSourceItem for the searched film: real fares, hall table, its own pvrinox.com deeplink. */
export function pvrOffer(
  film: PvrFilmAcrossCinemas,
  source: SourceConfig,
  cityName: string,
): RawSourceItem {
  const shows = film.shows;
  const minPrice = shows.reduce((m, s) => Math.min(m, s.from), Number.POSITIVE_INFINITY);
  const maxPrice = shows.reduce((m, s) => Math.max(m, s.to), 0);
  const theatres = Array.from(new Set(shows.map((s) => s.theatre)));
  const rows = pvrTheatreRows(film, cityName);
  const url = pvrMovieSessionsUrl(cityName, film.title, film.movieId);
  const band = maxPrice > minPrice ? `₹${minPrice}–₹${maxPrice}` : `₹${minPrice}`;
  const attrs: Record<string, any> = {
    image_url: film.poster || undefined,
    availability: 'now_showing',
    theatre_count: theatres.length,
    shows_today: shows.length,
    theatres: theatres.slice(0, 12).join(' | '),
    price_band: band,
    price_origin: 'PVR INOX live seat prices',
    showtimes: JSON.stringify(
      shows.slice(0, 24).map((s) => ({
        time: s.time,
        theatre: s.theatre,
        cinemaId: s.cinemaId,
        areas: s.areas.map((a) => ({ label: a.label, price: a.price })),
      })),
    ),
    theatre_rows: JSON.stringify(rows.slice(0, 40)),
    theatre_links: JSON.stringify(rows.slice(0, 24).map((r) => ({ theatre: r.theatre, time: r.times[0] || '', url: r.url }))),
    data_note: `PVR INOX's own fares, read live from its showtime API: ${band} across ${theatres.length} PVR INOX ${theatres.length === 1 ? 'cinema' : 'cinemas'} in ${cityName} today (${shows.length} shows).`,
    languages: film.languages.join(', ') || undefined,
    trailer_url: film.trailer || undefined,
  };
  if (film.trailer) attrs['trailer'] = film.trailer;
  return newRawItem(source, {
    title: film.title,
    price: Number.isFinite(minPrice) ? minPrice : undefined,
    seller: PVR_SELLER,
    sellerUrl: url || undefined,
    currency: 'INR',
    availability: 'in_stock',
    location: { city: cityName } as any,
    attributes: attrs,
    evidence: {
      sourceUrl: PVR_API.listing,
      sourceReference: String(film.movieId),
      extractedFields: [
        'title',
        'price_min',
        'price_max',
        'showtimes',
        'theatre_rows',
        'web_deeplink',
        ...(film.poster ? ['poster'] : []),
        ...(film.trailer ? ['trailer_url'] : []),
      ],
    } as any,
  });
}

export { matchesQuery };
