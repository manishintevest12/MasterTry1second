/**
 * Movies worker (India). A movies search runs ONLY this worker.
 * Real recently-released Indian films (Wikidata, CC0) for browse queries and real
 * movie facts for entity queries. Showtimes/ticket prices are honestly unknown —
 * booking platforms block plain HTTP and we never invent them.
 */
import { registerVerticalWorker, type VerticalWorker } from '../verticalWorker';
import { AcquisitionError } from '../../common/httpClient';
import { getOverride, dynamicScannerEngine } from '../../acquisition/selfHeal';
import { cffiFetch } from '../../common/curlCffiFetch';
import {
  PVR_API, PVR_HEADERS, pvrCityFor, pvrFilmInListing, mergePvrFilms, pvrOffer,
  parsePvrCities as parsePvrCitiesJson, parsePvrCinemas as parsePvrCinemasJson,
  type PvrCity, type PvrCinema,
} from '../parsers/pvrinox';
import {cityFromMovieQuery,  resolveBmsRegion, bmsDiscoverUrl, bmsDiscoverHeaders, parseMovieCards, normCity, extractMovieQuery, matchesQuery, effectiveMovieQuery , istTodayISO, bmsBuyTicketsUrl } from '../parsers/bookmyshow';
import { ticketnewCityKeys, parseTicketNewMoviesPage, parseTicketNewMovies, TICKETNEW_BASE } from '../parsers/ticketnew';
import {
  parseCinepolisPage, parseCinepolisMovies, CINEPOLIS_MOVIE_LIST_URL, CINEPOLIS_API_BASE, CINEPOLIS_API_HEADERS,
  parseCinepolisCities, cinepolisCityIdFor, splitNowPlaying,
} from '../parsers/cinepolis';
import { parseDistrictMovies, parseDistrictOffers, districtPriceBands, DISTRICT_MOVIES_URL } from '../parsers/district';
import { movieTheatreLink } from '../../affiliate/merchantLinks';
import { cheapestShow, movieSeatLink } from '../../affiliate/movieSeatLink';
import { gwCitySlug, gwCityMovieAggregates, gwCritique, gwMatch, extractTrailerUrl, type GwMovieAgg, theatreRowsFromShows } from '../parsers/districtGw';
import { imdbRatingFor } from '../parsers/imdbRatings';
import { bmsLiveTheatres } from '../parsers/bmsLive';
import { createHash } from 'node:crypto';


/** BookMyShow now-showing discovery (mandatory source #1 for movies).
 * Akamai fingerprints TLS, so the request rides the curl_cffi bridge (still browserless);
 * region comes from the public CDN regions.json; prices are honestly absent until the
 * quickbook showtimes contract is recovered (never fabricated). */
async function fetchJsonNode(url: string): Promise<any> {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new AcquisitionError('SERVER_ERROR', `regions fetch ${r.status}`);
  return r.json();
}


/** Match an offer title against gw aggregates. Tokens must line up in EITHER direction so
 * "Namit Malhotra's Ramayana" still matches the gateway's plain "Ramayana" card, while a
 * generic one-word hit can never steal another film's price band. */
export function matchAgg(aggs: Map<string, GwMovieAgg> | null, title: string): GwMovieAgg | null {
  if (!aggs || aggs.size === 0) return null;
  // Digits stay as tokens even when single-character, so "Drishyam 2" is never confused
  // with "Drishyam". Word tokens still need 2+ characters.
  const toks = (t: string) => t.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 1 || /^\d+$/.test(x));
  const nums = (t: string[]) => t.filter((x) => /^\d+$/.test(x)).join(',');
  const want = toks(title);
  if (!want.length) return null;
  let best: GwMovieAgg | null = null;
  let bestScore = 0;
  for (const agg of aggs.values()) {
    const have = toks(agg.title);
    if (!have.length) continue;
    // Sequels are different films: the numbering must agree exactly ("Drishyam" never
    // borrows "Drishyam 2"'s price band, and vice versa).
    if (nums(want) !== nums(have)) continue;
    const wantInHave = want.filter((x) => have.includes(x)).length;
    const haveInWant = have.filter((x) => want.includes(x)).length;
    // Full containment one way or the other === the same film ("Namit Malhotra's
    // Ramayana" -> gateway's plain "Ramayana"). A partial overlap is never enough.
    const score = Math.max(wantInHave === want.length ? want.length + 1 : 0, haveInWant === have.length ? have.length + 1 : 0);
    if (score > bestScore) { best = agg; bestScore = score; }
  }
  return best;
}

/**
 * City seat-price aggregates. Owner 30 Nov 2026: "data pura real time chahiye" — so the window
 * is 90 SECONDS, not ten minutes. The movie-level endpoint answers in ~300ms and returns every
 * cinema in the city in ONE round-trip, so a genuinely fresh walk fits inside the 2s answer;
 * the old 10-minute cache existed only because the per-cinema walk could not.
 *
 * Between walks the cached copy is served instantly and refreshed in the background, so a
 * busy city never makes a shopper wait for the network.
 */
const GW_TTL_MS = 90_000;
const GW_COLD_WAIT_MS = 2_200;
const gwAggCache = new Map<string, { at: number; host: 'district' | 'ticketnew'; aggs: Map<string, GwMovieAgg> }>();
const gwAggInflight = new Map<string, Promise<{ host: 'district' | 'ticketnew'; aggs: Map<string, GwMovieAgg> } | null>>();

type GwBundle = { host: 'district' | 'ticketnew'; aggs: Map<string, GwMovieAgg> };

const normQuery = (q: string | undefined) => (q || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function walkGwCity(city: string, maxCinemas = 40, query?: string): Promise<GwBundle | null> {
  const key = `gw|${city}|${normQuery(query)}`;
  const running = gwAggInflight.get(key);
  if (running) return running;
  const p = (async (): Promise<GwBundle | null> => {
    let host: 'district' | 'ticketnew' = 'district';
    let aggs = await gwCityMovieAggregates('district', city, maxCinemas, 12_000, query).catch(() => null);
    if (!aggs || aggs.size === 0) {
      host = 'ticketnew';
      aggs = await gwCityMovieAggregates('ticketnew', city, Math.min(4, maxCinemas), 12_000, query).catch(() => null);
    }
    if (!aggs || aggs.size === 0) return null;
    gwAggCache.set(key, { at: Date.now(), host, aggs });
    return { host, aggs };
  })();
  gwAggInflight.set(key, p);
  p.catch(() => {}).finally(() => { gwAggInflight.delete(key); });
  return p;
}

/** Widens an already-cached city to the full cinema list without ever blocking a search. */
async function walkGwCityDeep(city: string, query?: string): Promise<void> {
  const key = `gw|${city}|${normQuery(query)}`;
  const hit = gwAggCache.get(key);
  if (!hit || Date.now() - hit.at < 60_000) return; // just walked — nothing to add
  const aggs = await gwCityMovieAggregates(hit.host, city, 40, 12_000, query).catch(() => null);
  if (aggs && aggs.size >= hit.aggs.size) gwAggCache.set(key, { at: Date.now(), host: hit.host, aggs });
}

async function cachedGwAggregates(city: string, waitMs = GW_COLD_WAIT_MS, query?: string): Promise<GwBundle | null> {
  const hit = gwAggCache.get(`gw|${city}|${normQuery(query)}`);
  const fresh = hit && Date.now() - hit.at < GW_TTL_MS;
  if (fresh) return { host: hit!.host, aggs: hit!.aggs };
  // First pass covers the biggest 6 cinemas in one parallel round-trip (fast enough for the
  // 3s answer); the remaining cinemas are folded in by a background second pass that only
  // widens coverage, never delays a response.
  const load = walkGwCity(city, 40, query);
  if (!hit) {
    void load.then((b) => { if (b) void walkGwCityDeep(city, query); }).catch(() => {});
  }
  if (hit) return { host: hit.host, aggs: hit.aggs }; // stale-while-revalidate: never block a warm city
  if (waitMs <= 0) return null;
  return await Promise.race([load, new Promise<null>((r) => setTimeout(() => r(null), waitMs))]);
}

/**
 * Point the row's CTA at the SEAT MAP of the show whose price we print (owner 28 Oct).
 *
 * A BookMyShow row's own page can only list cinemas (its session API is edge-gated), so the
 * price shown on our card was never visible after the click and the cheapest hall was
 * impossible to pick. The fare we display is the mesh's real seat price, so the CTA goes to
 * that very show's seat map, and the card prints which platform owns the link ("opens on
 * TicketNew"). The source's own page stays on the row as `listing_url` - nothing is hidden.
 */
function applySeatCta(o: any): void {
  const attrs = o.attributes || {};
  const seatUrl = String(attrs['seat_url'] || '');
  if (!seatUrl) return;
  const own = String(o.sellerUrl || '');
  if (own && own !== seatUrl && !attrs['listing_url']) attrs['listing_url'] = own;
  o.sellerUrl = seatUrl;
}

/** Attach gw real seat prices / theatres / shows + IMDb rating to an offer. Best-effort, honest skip. */
async function enrichWithGw(
  o: any,
  aggs: Map<string, GwMovieAgg> | null,
  gwHost: 'district' | 'ticketnew',
  forSite?: string,
  cityForLinks?: string,
): Promise<void> {
  const agg = matchAgg(aggs, String(o.title || ''));
  if (agg) {
    // DECLARED FIRST (owner 2 Dec 2026): every deeplink below needs the city and today's date, and
    // the theatre-row block used them while they were still declared further down. esbuild renames
    // the shadowed copy to `cityName2`, so production threw "Cannot access 'cityName2' before
    // initialization" for EVERY District offer and the card shipped with BookMyShow alone.
    // The city also has to come from the CALLER: a gw offer carries no `location`, and TicketNew's
    // seat route needs the city slug, so an empty one silently cost every TicketNew row its link.
    const cityName = String(cityForLinks || (o.location as any)?.city || '');
    const showDate = istTodayISO();
    o.price = agg.minPrice; // REAL area-level seat price observed in live sessions
    o.attributes = o.attributes || {};
    o.attributes['price_band'] = agg.minPrice < agg.maxPrice ? `₹${agg.minPrice}–₹${agg.maxPrice}` : `₹${agg.minPrice}`;
    o.attributes['theatres'] = agg.theatres.slice(0, 12).join(' | ');
    o.attributes['theatre_count'] = agg.theatres.length;
    o.attributes['shows_today'] = agg.showCount;
    o.attributes['showtimes'] = JSON.stringify(agg.shows.slice(0, 24)); // [{time,theatre,areas:[{label,price}]}]
    // THEATRE TABLE (owner 30 Nov): one row per cinema with its own real cheapest/dearest
    // seat class for this film today. This is the comparison that actually moves price —
    // inside a city, hall to hall, not platform to platform.
    // Prefer the aggregate's own table; if this aggregate predates it (a cached or fallback
    // walk), derive the identical table from the shows we already have.
    const theatreRows = agg.theatreRows.length ? agg.theatreRows : theatreRowsFromShows(agg.shows);
    if (theatreRows.length) {
      // EVERY ROW IS A DEEPLINK (owner 30 Nov 2026). A theatre row carries the sid/mid/fid/cid
      // of that hall's cheapest priced show, so tapping it opens THAT cinema's seat map — the
      // price the user read is the price they land on. A row with no buildable link is still
      // shown, just not tappable: a dead link is worse than none.
      const rows = theatreRows.slice(0, 40).map((r) => {
        const url = r.link
          ? movieSeatLink({
              host: gwHost,
              city: cityName,
              cinemaId: r.cinemaId,
              cinemaName: r.theatre,
              sid: r.link.sid,
              mid: r.link.mid,
              cid: r.cinemaId,
              fid: r.link.fid,
              contentId: (r.link.contentId as any) ?? agg.contentId ?? undefined,
              dateISO: showDate,
            })
          : '';
        return {
          theatre: r.theatre,
          from: r.from,
          to: r.to,
          shows: r.shows,
          times: r.times,
          ...(url ? { url } : {}),
        };
      });
      o.attributes['theatre_rows'] = JSON.stringify(rows);
      (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'theatre_rows'];
    }
    // Owner 27 Oct: every theatre row needs its OWN working booking link, so the
    // user lands on that cinema instead of searching it again. Owner 28 Oct: it must go one
    // step further — straight to the SEAT MAP of the show whose price we print, because the
    // cinema list hides which hall is actually cheapest. Session ids (sid/mid/fid/cid) come
    // from the same gateway payload, so the link is built, never guessed.
    {
      // Every printed show carries its own seat link, so the cap matches the 24 shows we publish
      // (owner 30 Nov 2026: "make sure everything is deeplink").
      const links = agg.shows.slice(0, 24)
        .map((sh) => ({
          theatre: sh.theatre,
          time: sh.time,
          url: movieSeatLink({
            host: gwHost,
            city: cityName,
            cinemaId: sh.cinemaId,
            cinemaName: sh.theatre,
            sid: sh.sid,
            mid: sh.mid,
            cid: sh.cinemaId,
            fid: sh.fid,
            contentId: sh.contentId ?? agg.contentId ?? undefined,
            dateISO: showDate,
          }),
        }))
        .filter((x) => x.url);
      if (links.length) o.attributes['theatre_links'] = JSON.stringify(links);
    }
    // The single cheapest show in the city, with a seat-map link: this is what the card's
    // CTA uses so the price the user clicked is the price they land on.
    const cheapest = cheapestShow(agg.shows, {
      host: gwHost,
      city: cityName,
      dateISO: showDate,
      contentId: agg.contentId,
    });
    if (cheapest) {
      o.attributes['cheapest_show'] = JSON.stringify(cheapest);
      (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'cheapest_show'];
      if (cheapest.url) {
        // Applied to the row's CTA after enrichment (applySeatCta): the trailer/imdb steps below
        // still need the source's own movie page, so the swap happens last.
        o.attributes['seat_url'] = cheapest.url;
        o.attributes['book_platform'] = cheapest.platform;
        o.attributes['book_note'] = `Seat map for the cheapest show: ${cheapest.theatre} ${cheapest.time} · ${cheapest.seatClass} ₹${cheapest.price} (opens on ${cheapest.platform})`;
      }
    }
    o.attributes['data_note'] = forSite
      ? `Seat prices (₹${agg.minPrice}–₹${agg.maxPrice}) observed in live ${gwHost === 'district' ? 'District' : 'TicketNew'} sessions across ${agg.theatres.length} theatres for this movie in this city. Exact fare on ${forSite} is shown at seat selection.`
      : `Real area-level seat prices (₹${agg.minPrice}–₹${agg.maxPrice}) observed in live sessions across ${agg.theatres.length} theatres via District/TicketNew's public sessions gateway`;
    (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'price_min', 'price_max', 'theatres', 'shows_today'];
    const crit = agg.contentId ? await gwCritique(gwHost, agg.contentId).catch(() => null) : null;
    if (crit) {
      if (crit.ratings.length) {
        o.attributes['critic_rating'] = crit.ratings.map((r) => `${r.value} (${r.ratedBy})`).slice(0, 3).join(' | ');
        (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'critic_rating'];
      }
      if (crit.reviews.length) {
        const r0 = crit.reviews[0];
        o.attributes['critic_review'] = `${r0.source ? `[${r0.source}] ` : ''}${r0.text}`;
        (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'critic_review'];
      }
    }
  }
  const imdb = await imdbRatingFor(String(o.title || '')).catch(() => null);
  if (imdb) {
    o.attributes = o.attributes || {};
    o.attributes['imdb_rating'] = `${imdb.rating.toFixed(1)} (${imdb.votes.toLocaleString('en-IN')} votes)`;
    o.attributes['imdb_id'] = imdb.tt;
    (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'imdb_rating'];
  }
}

/** city|title -> last observed seat price (24h), so a gateway blip never blanks BMS prices. */
const bmsLastPrice = new Map<string, { at: number; price: number; band?: string; note?: string }>();

export const moviesWorker: VerticalWorker = {
  vertical: 'movies',
  tasks: [
    {
      sourceId: 'w_movies_bookmyshow',
      name: 'Movies worker: BookMyShow now-showing discovery (posters + deeplinks, city-aware)',
      priority: 1,
      maxPerMinute: 6,
      timeoutMs: 60_000,
      run: async (ctx) => {
        const raw = String(ctx.query.rawQuery || '').trim();
        const entity = String(ctx.query.entityName || '').trim();
        const typedCity = await cityFromMovieQuery(String(ctx.query.rawQuery || ''), ctx.query.location?.city, fetchJsonNode);
        const region = await resolveBmsRegion(typedCity, fetchJsonNode);
        const healedBase = await getOverride('w_movies_bookmyshow', 'explore_api_path').then(async (pth) => { const host = await getOverride('w_movies_bookmyshow', 'api_host'); return pth && host ? `${host}${pth}/v1/discover` : null; }).catch(() => null);
        let res = await cffiFetch(bmsDiscoverUrl(region, healedBase), { headers: bmsDiscoverHeaders(region), timeoutMs: 25_000 });
        if ((res.status === 404 || res.status === 410) && !healedBase) {
          // SOURCE_DRIFT: endpoint moved. Re-scan public bundles, retry once with the healed base.
          const rep = await dynamicScannerEngine.heal('w_movies_bookmyshow').catch(() => null);
          const fresh = rep?.healed ? await getOverride('w_movies_bookmyshow', 'explore_api_path').then(async (pth) => { const host = await getOverride('w_movies_bookmyshow', 'api_host'); return pth && host ? `${host}${pth}/v1/discover` : null; }).catch(() => null) : null;
          if (fresh) res = await cffiFetch(bmsDiscoverUrl(region, fresh), { headers: bmsDiscoverHeaders(region), timeoutMs: 25_000 });
        }
        if (res.status === 403 || res.status === 429) {
          throw new AcquisitionError(res.status === 403 ? 'FORBIDDEN' : 'RATE_LIMITED', `BMS blocked: ${res.status}`, res.status);
        }
        if (res.status !== 200) throw new AcquisitionError('SERVER_ERROR', `BMS discovery ${res.status}`, res.status);
        const payload = JSON.parse(res.body);
        // Strip generic + location tokens so strict title matching compares the movie
        // name only ("jailer 2 movie tickets bengaluru" -> "jailer 2").
        const stripTokens = (normCity(region.regionName) + ' ' + normCity(String(ctx.query.location?.city || ''))).split(' ').filter(Boolean);
        const queryTerm = entity ? effectiveMovieQuery(extractMovieQuery(entity, stripTokens)) : '';
        const fingerprint = createHash('sha256').update(res.body).digest('hex').slice(0, 16);
        let cards = parseMovieCards(payload, ctx.source, region, queryTerm, fingerprint);
        // Owner 27 Oct: a real title that is not in this city's now-showing list used to end
        // in a blank "not found" page. Say it plainly and show the films that ARE playing
        // here (real rows, real prices) instead of nothing.
        if (cards.length === 0 && queryTerm) {
          const playing = parseMovieCards(payload, ctx.source, region, '', fingerprint);
          cards = playing.slice(0, 12).map((o) => {
            o.attributes = o.attributes || {};
            o.attributes['match_note'] = `"${queryTerm}" is not showing in ${region.regionName} right now. Here is what is playing in ${region.regionName}.`;
            o.attributes['not_showing_query'] = queryTerm;
            return o;
          });
        }
        // BMS' own quickbook/session API is edge-blocked, so its cards had NO price. The same
        // movie in the same city is sold in the same theatres on District/TicketNew, whose public
        // sessions gateway exposes live seat prices. Attach that observed band to BMS cards
        // (labelled with its true origin). One cached city walk serves every search, so the
        // 3s budget is never spent on it, and a 24h last-known price covers a cold cache.
        // Honest skip when neither exists.
        const gwCity = gwCitySlug(typedCity || region.regionName || '');
        const gwBundle = gwCity ? await cachedGwAggregates(gwCity, GW_COLD_WAIT_MS, queryTerm) : null;
        const aggs: Map<string, GwMovieAgg> | null = gwBundle?.aggs || null;
        const host: 'district' | 'ticketnew' = gwBundle?.host || 'district';
        const keyOf = (o: any) => `${normCity(region.regionName)}|${String(o.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
        for (const o of cards.slice(0, 14)) {
          try {
            const agg = matchAgg(aggs, String(o.title || ''));
            if (agg) {
              o.price = agg.minPrice;
              o.attributes = o.attributes || {};
              o.attributes['price_band'] = agg.minPrice < agg.maxPrice ? `₹${agg.minPrice}–₹${agg.maxPrice}` : `₹${agg.minPrice}`;
              o.attributes['theatres'] = agg.theatres.slice(0, 6).join(' | ');
              o.attributes['theatre_count'] = String(agg.theatres.length);
              o.attributes['shows_today'] = String(agg.showCount);
              o.attributes['showtimes'] = JSON.stringify(agg.shows.slice(0, 5));
              // Owner 29 Oct, SUPERSEDES the 28 Oct CTA swap: "bookmyshow ke saamne district ka
              // logo aa raha hai aur redirection district ke seat par ho raha hai, jab ki
              // bookmyshow ke seat par hona chahiye". A BookMyShow row is BookMyShow's offer:
              // it must carry BookMyShow's own branding and its own booking page. Pointing it
              // at the mesh's seat map (a) mislabelled the row as District/TicketNew, and
              // (b) took the user to a different merchant than the one they clicked.
              // The mesh fare is still printed (it IS the live seat price of these very
              // theatres) but the CTA now stays on BookMyShow's buytickets page for the same
              // movie + date, and the note says where the fare came from. District and
              // TicketNew keep their own seat-map rows untouched.
              o.attributes['book_platform'] = 'BookMyShow';
              o.attributes['price_origin'] = 'live seat prices observed at these theatres (District/TicketNew sessions)';
              const bmsCta = String(o.sellerUrl || '');
              if (!/^https:\/\/in\.bookmyshow\.com\//.test(bmsCta)) {
                const ev = String(o.attributes['event_code'] || '').trim()
                  || (String(o.attributes['image_url'] || '').match(/\/(et\d{6,})-/i) || [])[1]
                  || '';
                const rebuilt = ev ? bmsBuyTicketsUrl(region, ev) : '';
                if (rebuilt) o.sellerUrl = rebuilt;
              }
              o.attributes['data_note'] = `Seat prices (₹${agg.minPrice}–₹${agg.maxPrice}) are the live fares observed at these ${agg.theatres.length} theatres in ${region.regionName} today. BookMyShow opens its own showtime list for this movie and date; the fare there is BookMyShow's own.`;
              delete o.attributes['seat_url'];
              delete o.attributes['book_note'];
              (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'price_min', 'price_max', 'theatres', 'shows_today'];
              bmsLastPrice.set(keyOf(o), { at: Date.now(), price: agg.minPrice, band: o.attributes['price_band'], note: o.attributes['data_note'] });
            } else {
              const last = bmsLastPrice.get(keyOf(o));
              if (last && Date.now() - last.at < 24 * 3600_000) {
                o.price = last.price;
                o.attributes = o.attributes || {};
                o.attributes['price_band'] = last.band || '';
                o.attributes['data_note'] = `${last.note || 'Seat price observed earlier'} (last observed ${Math.round((Date.now() - last.at) / 60000)} min ago)`;
              }
            }
          } catch { /* a single card never fails the source */ }
        }

        // ── BookMyShow's OWN live fares (owner 30 Nov 2026) ─────────────────────────────
        // BMS publishes no fare in its HTML and 429s a plain HTTPS call. Its seat-flow JSON
        // endpoint is therefore HARVESTED once by a stealth browser and REPLAYED by curl_cffi
        // (server/workers/parsers/bmsLive.ts): no browser on the hot path, real live numbers.
        // The harvest is per movie page, so a COLD movie may finish it after the answer has
        // gone out (waitMs). The recipe it leaves behind makes every later call ~200ms.
        // Applied ONLY to the movie whose page was harvested: a fare is never carried across
        // titles, and a block is reported in words instead of a silent "Price on site".
        try {
          const harvestCard = cards.find((o) => String(o.attributes?.['booking_url'] || '').startsWith('https://in.bookmyshow.com/'));
          const pageUrl = String(harvestCard?.attributes?.['booking_url'] || '');
          const bmsCity = gwCitySlug(typedCity || region.regionName || '');
          if (pageUrl && bmsCity) {
            const live = await bmsLiveTheatres({
              citySlug: bmsCity,
              pageUrl,
              movieKey: String(harvestCard?.attributes?.['booking_code'] || bmsCity),
              waitMs: 1_500,
            }).catch(() => null);
            const title = String(harvestCard?.title || '');
            if (live?.ok && live.theatreRows.length) {
              const rows = live.theatreRows;
              const cheapest = rows.find((r) => r.from != null) || null;
              const top = rows.reduce((m, r) => Math.max(m, r.to ?? 0), cheapest?.from ?? 0);
              for (const o of cards) {
                if (String(o.title || '') !== title) continue;
                o.attributes = o.attributes || {};
                // Same rule on the BMS leg: every hall row opens BMS's own showtime list for
                // this film and date (we hold no per-show ids there, so that page IS the link).
                const bmsRows = rows.slice(0, 40).map((r) => ({ ...r, ...(pageUrl ? { url: pageUrl } : {}) }));
                o.attributes['theatre_rows'] = JSON.stringify(bmsRows);
                o.attributes['theatre_count'] = rows.length as any;
                o.attributes['shows_today'] = live.shows.length as any;
                if (cheapest?.from != null) {
                  o.price = cheapest.from;
                  o.attributes['price_band'] = top > cheapest.from ? `₹${cheapest.from}–₹${top}` : `₹${cheapest.from}`;
                  o.attributes['price_origin'] = 'BookMyShow live seat prices';
                  o.attributes['data_note'] = `BookMyShow's own fares, read live from its showtime endpoint: ₹${cheapest.from}–₹${top} across ${rows.length} theatres in ${region.regionName} today.`;
                  (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'price_min', 'price_max', 'theatre_rows'];
                }
              }
            } else if (live && !live.ok) {
              const note = live.blocked
                ? 'BookMyShow refused the browser at its edge, so its own fare is unavailable right now'
                : live.reason === 'capability'
                  ? 'BookMyShow live fares need Playwright/Chromium installed on this host'
                  : 'BookMyShow showtime endpoint returned no readable fare';
              for (const o of cards) {
                if (String(o.title || '') !== title) continue;
                o.attributes = o.attributes || {};
                o.attributes['bms_live_note'] = note;
              }
            }
          }
        } catch { /* the live BMS leg never fails the source */ }
        return cards;
      },
    },
    {
      sourceId: 'w_movies_ticketnew',
      name: 'Movies worker: TicketNew now-showing (Next.js __NEXT_DATA__, city-aware)',
      priority: 8,
      maxPerMinute: 6,
      timeoutMs: 45_000,
      run: async (ctx) => {
        const entity = String(ctx.query.entityName || '').trim();
        const city = (await cityFromMovieQuery(String(ctx.query.rawQuery || ''), ctx.query.location?.city, fetchJsonNode)) || '';
        const keys = ticketnewCityKeys(city);
        if (keys.length === 0) return []; // city unknown to TicketNew — honest empty, no substitute
        const queryTerm = entity ? effectiveMovieQuery(extractMovieQuery(entity, (normCity(city)).split(' ').filter(Boolean))) : '';
        let lastErr: any = null;
        for (const key of keys.slice(0, 2)) {
          try {
            // A host that redirects is not a blocked host: follow the edge's own Location once
            // (owner 2 Dec 2026 — www.ticketnew.com 301s to the apex, which cost us the source).
            let res = await cffiFetch(`${TICKETNEW_BASE}/movies/${key}`, { timeoutMs: 25_000, returnHeaders: true });
            const redirect = Number(res.status) >= 300 && Number(res.status) < 400
              ? String(res.headers?.location || res.headers?.Location || '')
              : '';
            if (redirect) {
              const next = /^https?:\/\//i.test(redirect) ? redirect : `${TICKETNEW_BASE}${redirect.startsWith('/') ? '' : '/'}${redirect}`;
              res = await cffiFetch(next, { timeoutMs: 25_000 });
            }
            if (res.status === 403 || res.status === 429) {
              throw new AcquisitionError(res.status === 403 ? 'FORBIDDEN' : 'RATE_LIMITED', `TicketNew blocked: ${res.status}`, res.status);
            }
            if (res.status !== 200) { lastErr = new Error(`TN listing ${res.status}`); continue; }
            const movies = parseTicketNewMoviesPage(res.body, key);
            if (movies.length === 0) { lastErr = new Error('no movies parsed'); continue; }
            const offers = parseTicketNewMovies(movies, ctx.source, key, queryTerm);
            // REAL SEAT PRICES + THEATRES: TicketNew runs the same District gw mesh.
            // Fetch the city's cinema sessions (guest token) and attach live prices.
            const aggs = await gwCityMovieAggregates('ticketnew', key, 8).catch(() => null);
            for (const o of offers.slice(0, 5)) await enrichWithGw(o, aggs, 'ticketnew', undefined, city);
            return offers;
          } catch (e: any) {
            lastErr = e;
            if (e instanceof AcquisitionError && (e.failureClass === 'FORBIDDEN' || e.failureClass === 'RATE_LIMITED')) throw e;
          }
        }
        if (lastErr instanceof AcquisitionError) throw lastErr;
        return []; // honest empty when the listing pages do not resolve
      },
    },
    {
      sourceId: 'w_movies_cinepolis',
      name: 'Movies worker: Cinepolis India listing (Next.js SSR __NEXT_DATA__, now-showing + coming-soon)',
      priority: 9,
      maxPerMinute: 6,
      timeoutMs: 30_000,
      run: async (ctx) => {
        const entity = String(ctx.query.entityName || '').trim();
        const city = (await cityFromMovieQuery(String(ctx.query.rawQuery || ''), ctx.query.location?.city, fetchJsonNode)) || '';
        const queryTerm = entity ? effectiveMovieQuery(extractMovieQuery(entity, (normCity(city)).split(' ').filter(Boolean))) : '';
        // Owner 23 Oct: city-wise now-playing via Cinepolis's own guest JSON API
        // (live-verified). Falls back to the SSR scrape (coming-soon only) when
        // the API or the city lookup comes up empty — never invents movies.
        let data: { nowPlaying: any[]; comingSoon: any[] } | null = null;
        // The chain's own city list is the authority on where it has cinemas (owner 2 Dec 2026).
        // A city it does not list has NO Cinepolis screen, so the honest answer is "not here" —
        // not a generic empty and not a coming-soon page from another city.
        let cityId: number | null = null;
        let cityListRead = false;
        try {
          const citiesRes = await cffiFetch(`${CINEPOLIS_API_BASE}/movies/cities?all=all`, { timeoutMs: 15_000, impersonate: 'chrome', headers: CINEPOLIS_API_HEADERS });
          if (citiesRes.status === 200) {
            const ids = parseCinepolisCities(JSON.parse(citiesRes.body || '{}'));
            if (ids.size) {
              cityListRead = true;
              cityId = cinepolisCityIdFor(ids, city);
            }
          }
        } catch { /* API hiccup -> SSR fallback below */ }
        if (cityListRead && !cityId) {
          throw new AcquisitionError('NOT_FOUND', `Cinepolis India has no cinema in "${city}" (its own city list does not include it)`);
        }
        try {
          if (cityId) {
            const npRes = await cffiFetch(`${CINEPOLIS_API_BASE}/movies/now-playing/?city_id=${cityId}`, { timeoutMs: 20_000, impersonate: 'chrome', headers: { ...CINEPOLIS_API_HEADERS, city_id: String(cityId) } });
            if (npRes.status === 200) {
              const rows = JSON.parse(npRes.body || '{}')?.data || [];
              if (Array.isArray(rows) && rows.length) data = splitNowPlaying(rows);
            }
          }
        } catch { /* API hiccup -> SSR fallback below */ }
        if (!data || (data.nowPlaying.length === 0 && data.comingSoon.length === 0)) {
          const res = await cffiFetch(CINEPOLIS_MOVIE_LIST_URL, { timeoutMs: 25_000 });
          if (res.status === 403 || res.status === 429) {
            throw new AcquisitionError(res.status === 403 ? 'FORBIDDEN' : 'RATE_LIMITED', `Cinepolis blocked: ${res.status}`, res.status);
          }
          if (res.status !== 200) throw new AcquisitionError('SERVER_ERROR', `Cinepolis listing ${res.status}`, res.status);
          const scraped = parseCinepolisPage(res.body);
          if (scraped.nowPlaying.length || scraped.comingSoon.length) data = scraped;
        }
        if (!data || (data.nowPlaying.length === 0 && data.comingSoon.length === 0)) {
          throw new AcquisitionError('EMPTY_RESPONSE', 'Cinepolis page carried no parseable movies');
        }
        const offers = parseCinepolisMovies(data, ctx.source, queryTerm, city);
        // REAL seat prices: the District/TicketNew gw mesh exposes city-level
        // area prices for the same movie (seller-agnostic). Same enrichment the
        // TicketNew worker applies; honest no-price when the mesh has no match.
        const tnKeys = ticketnewCityKeys(city);
        if (tnKeys.length) {
          const aggs = await gwCityMovieAggregates('ticketnew', tnKeys[0], 8).catch(() => null);
          for (const o of offers.slice(0, 5)) await enrichWithGw(o, aggs, 'ticketnew', 'Cinepolis India', city);
        }
        return offers;
      },
    },
    {
      // PVR INOX (mandatory source, owner 2 Dec 2026: "pvr ... fix kro"). This used to be a bare
      // probe: the chain's site edge-gates datacenter IPs, so it only reported "gate open, parsing
      // pending" and contributed nothing. The site's data routes are PUBLIC JSON (no cookies, no
      // token): city list -> cinema list -> per-cinema movie listing, and the listing's show rows
      // carry the hall's real seat-class fares plus a bookingId. All of it is read live here and
      // the card opens PVR INOX's own showtime page for the film (see parsers/pvrinox.ts).
      sourceId: 'w_movies_pvrinox',
      name: 'Movies worker: PVR INOX own site (public city/cinema/showtime JSON, live seat fares)',
      priority: 8,
      maxPerMinute: 8,
      timeoutMs: 45_000,
      run: async (ctx) => {
        const entity = String(ctx.query.entityName || '').trim();
        const city = (await cityFromMovieQuery(String(ctx.query.rawQuery || ''), ctx.query.location?.city, fetchJsonNode)) || '';
        if (!city) throw new AcquisitionError('EMPTY_RESPONSE', 'PVR INOX needs a city: this query names none, so no showtime can be priced');
        const queryTerm = entity ? effectiveMovieQuery(extractMovieQuery(entity, (normCity(city)).split(' ').filter(Boolean))) : '';
        if (!queryTerm) return []; // a city-only browse has no single film to price
        const pvrCity = pvrCityFor(await pvrCities(), city);
        if (!pvrCity) {
          // PVR INOX's own city list is the authority: a city it does not list has no PVR INOX
          // cinema, so an empty answer here is the truth, not a failure.
          return [];
        }
        const film = await pvrFilmForCity(pvrCity, queryTerm);
        if (!film) return [];
        return [pvrOffer(film, ctx.source, pvrCity.cityName)];
      },
    },

    {
      sourceId: 'w_movies_district',
      name: 'Movies worker: District by Zomato / Paytm movies (schema.org JSON-LD ItemList, web deeplinks)',
      priority: 8,
      maxPerMinute: 6,
      timeoutMs: 55_000,
      run: async (ctx) => {
        const entity = String(ctx.query.entityName || '').trim();
        const city = (await cityFromMovieQuery(String(ctx.query.rawQuery || ''), ctx.query.location?.city, fetchJsonNode)) || '';
        const queryTerm = entity ? effectiveMovieQuery(extractMovieQuery(entity, (normCity(city)).split(' ').filter(Boolean))) : '';
        const res = await cffiFetch(DISTRICT_MOVIES_URL, { timeoutMs: 25_000 });
        if (res.status === 403 || res.status === 429) {
          throw new AcquisitionError(res.status === 403 ? 'FORBIDDEN' : 'RATE_LIMITED', `District blocked: ${res.status}`, res.status);
        }
        if (res.status !== 200) throw new AcquisitionError('SERVER_ERROR', `District movies page ${res.status}`, res.status);
        const movies = parseDistrictMovies(res.body);
        if (movies.length === 0) throw new AcquisitionError('EMPTY_RESPONSE', 'District page carried no parseable JSON-LD movies');
        const offers = parseDistrictOffers(movies, ctx.source, queryTerm);
        // REAL SEAT PRICES + THEATRES + CRITICS: District's public gw sessions carry live
        // area-level prices (the same prices the seat-selection flow charges). Aggregate the
        // city's cinema sessions with a guest token, then deep-dive movie pages for trailers.
        const gwCity = gwCitySlug(city);
        // Owner 30 Nov 2026 ("data pura real time"): fetch ONLY the film that was asked for.
        // A 10-movie city walk is ~5s in Mumbai and can outlive the answer window, which is
        // exactly how a card ends up published with no fare; one listing + one sessions call
        // is ~600-1000ms and still covers every cinema in the city.
        const aggs = gwCity
          ? await gwCityMovieAggregates('district', gwCity, 40, 12_000, queryTerm).catch(() => null)
          : null;
        if (!aggs || aggs.size === 0) {
          // Say WHY instead of shipping a silently unpriced card.
          const note = !gwCity
            ? 'City could not be resolved from this query, so no live seat prices were fetched'
            : `Live gateway returned no sessions for "${queryTerm || 'this film'}" in ${gwCity} right now`;
          for (const o of offers.slice(0, 5)) {
            o.attributes = o.attributes || {};
            o.attributes['gw_note'] = note;
          }
        }
        for (const o of offers.slice(0, 5)) {
          await enrichWithGw(o, aggs, 'district', undefined, city);
          // CTA swap happens AFTER the trailer/imdb steps, which need the source's own page.
          // Trailer: the movie's own web page embeds the YouTube trailer (SSR).
          const url = String(o.sellerUrl || '');
          if (!/^https:\/\/www\.district\.in\/movies\//.test(url)) continue;
          try {
            const page = await cffiFetch(url, { timeoutMs: 20_000 });
            if (page.status !== 200) continue;
            const trailer = extractTrailerUrl(page.body);
            if (trailer) {
              o.attributes = o.attributes || {};
              o.attributes['trailer_url'] = trailer;
              (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'trailer_url'];
            }
            // Fallback price source when the gw mesh declined for this city: the session
            // price histogram on the movie page (band-level, still real District data).
            if (o.price == null) {
              const band = districtPriceBands(page.body);
              if (band) {
                o.price = band.from;
                o.attributes = o.attributes || {};
                o.attributes['price_band'] = `₹${band.from}–₹${band.to}`;
                o.attributes['data_note'] = `Ticket prices from District's session price bands (₹${band.from}–₹${band.to} across shows today); exact seat fare appears in the seat-selection flow`;
                (o.evidence as any).extractedFields = [...((o.evidence as any).extractedFields || []), 'price_band_from', 'price_band_to'];
              }
            }
          } catch { /* trailer/page deep-dive is best-effort; the offer stays honest without it */ }
        }
        // Only now move each CTA onto the cheapest show's seat map (trailer/imdb above needed
        // the source's own movie page).
        offers.forEach(applySeatCta);
        return offers;
      },
    },
  ],
};
registerVerticalWorker(moviesWorker);

// ── PVR INOX (own site) ───────────────────────────────────────────────────────────────────────
// Three public JSON calls stand between a query and a real PVR INOX fare: the chain's city list
// (rarely changes), its cinemas for that city (rarely changes), and one movie listing per cinema
// (changes all day). Each layer is cached for exactly that reason, so a warm search costs one
// listing round per cinema instead of four calls.
const PVR_CITY_TTL_MS = 6 * 60 * 60 * 1000;
const PVR_CINEMA_TTL_MS = 10 * 60 * 1000;
const PVR_FILM_TTL_MS = 90 * 1000;
/** How many cinemas a single search may read: the nearest ones, so a 20-cinema city still answers. */
const PVR_MAX_CINEMAS = 10;
const PVR_FETCH_BUDGET_MS = 9_000;

let pvrCityCache: { at: number; cities: PvrCity[] } | null = null;
const pvrCinemaCache = new Map<string, { at: number; cinemas: PvrCinema[] }>();
const pvrFilmCache = new Map<string, { at: number; film: Awaited<ReturnType<typeof mergePvrFilms>> }>();

async function pvrJson(url: string): Promise<any> {
  const r = await cffiFetch(url, { impersonate: 'chrome', timeoutMs: 15_000, headers: PVR_HEADERS });
  if (r.status === 403 || r.status === 429) {
    throw new AcquisitionError(r.status === 403 ? 'FORBIDDEN' : 'RATE_LIMITED', `PVR INOX refused the request: HTTP ${r.status}`, r.status);
  }
  if (r.status !== 200) throw new AcquisitionError('SERVER_ERROR', `PVR INOX ${url.replace(/\?.*$/, '')} -> HTTP ${r.status}`, r.status);
  try {
    return JSON.parse(r.body || '{}');
  } catch {
    throw new AcquisitionError('EMPTY_RESPONSE', `PVR INOX ${url.replace(/\?.*$/, '')} answered with no JSON`);
  }
}

/** The chain's own city list (with each city's centre, which the cinema call requires). */
async function pvrCities(): Promise<PvrCity[]> {
  const now = Date.now();
  if (pvrCityCache && now - pvrCityCache.at < PVR_CITY_TTL_MS) return pvrCityCache.cities;
  const cities = parsePvrCitiesJson(await pvrJson(PVR_API.cities));
  if (cities.length) pvrCityCache = { at: now, cities };
  return cities;
}

async function pvrCinemasFor(city: PvrCity): Promise<PvrCinema[]> {
  const key = String(city.cityId);
  const now = Date.now();
  const hit = pvrCinemaCache.get(key);
  if (hit && now - hit.at < PVR_CINEMA_TTL_MS) return hit.cinemas;
  const lat = city.latitude ?? 0;
  const long = city.longitude ?? 0;
  const json = await pvrJson(
    `${PVR_API.cinemas}?cityId=${city.cityId}&city=${city.cityId}&lat=${lat}&long=${long}&listingType=LIST_VIEW`,
  );
  const cinemas = parsePvrCinemasJson(json);
  if (cinemas.length) pvrCinemaCache.set(key, { at: now, cinemas });
  return cinemas;
}

/** The searched film across the city's nearest PVR INOX cinemas, with every priced show. */
async function pvrFilmForCity(city: PvrCity, queryTerm: string) {
  const key = `${city.cityId}|${queryTerm.toLowerCase()}`;
  const now = Date.now();
  const hit = pvrFilmCache.get(key);
  if (hit && now - hit.at < PVR_FILM_TTL_MS) return hit.film;
  const cinemas = (await pvrCinemasFor(city)).slice(0, PVR_MAX_CINEMAS);
  if (!cinemas.length) return null;
  const match = (title: string) => matchesQuery(title, queryTerm);
  const deadline = now + PVR_FETCH_BUDGET_MS;
  const settled = await Promise.all(
    cinemas.map(async (cinema) => {
      if (Date.now() > deadline) return null;
      try {
        const json = await pvrJson(`${PVR_API.listing}?city=${city.cityId}&cinemaId=${cinema.theatreId}`);
        const film = pvrFilmInListing(json, cinema, match);
        return film ? { cinema, film } : null;
      } catch {
        return null; // one cinema never fails the source
      }
    }),
  );
  const film = mergePvrFilms(settled.filter(Boolean) as any);
  pvrFilmCache.set(key, { at: Date.now(), film });
  if (pvrFilmCache.size > 200) pvrFilmCache.delete(pvrFilmCache.keys().next().value as string);
  return film;
}

/** Warm the seat-price cache for India's biggest cities at boot (staggered, never blocking).
 * Owner rule: a first-ever movie search must not be the request that discovers prices. */
const MOVIE_WARM_CITIES = ['indore', 'mumbai', 'delhi', 'bengaluru', 'pune', 'hyderabad', 'chennai', 'kolkata', 'ahmedabad', 'jaipur', 'lucknow', 'surat'];
if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
  MOVIE_WARM_CITIES.forEach((city, i) => {
    const t = setTimeout(() => { void cachedGwAggregates(city, 0).catch(() => {}); }, 4_000 + i * 1_500);
    (t as any).unref?.();
  });
}
