/**
 * MOVIES CITY GATE (owner 2 Dec 2026: "movies mai result city wise chaiye, jaise ki jb user city select kre indore
 * tho result indore city wise aaye").
 *
 * Measured live before this gate: a movies search for Indore answered with BookMyShow rows whose own URLs pointed at
 * MUMBAI, NCR and UDAIPUR - the listing source returns every city it knows, and nothing filtered them. A shopper in
 * Indore was shown another city's cinemas and fares.
 *
 * Rule, deliberately conservative: a row is dropped only when its own URL NAMES a city and that city is not the
 * requested one. A row that names no city (District's movie pages, a poster-only card) is kept - unproven is not
 * wrong. Aliases ("bengaluru"/"bangalore") come from the shared city alias table.
 */
import { cityVariants, canonicalCity } from '../common/cityAlias';

const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** City a movie row's URL names, if any. */
export function movieCityFromUrl(rawUrl: string): string {
  const url = String(rawUrl || '');
  if (!url) return '';
  let path = '';
  try { path = new URL(url).pathname; } catch { return ''; }
  const segs = path.split('/').filter(Boolean).map((s) => s.toLowerCase());
  if (!segs.length) return '';

  // BookMyShow: /movies/<CITYCODE>/<city-slug>/buytickets/...
  const mi = segs.indexOf('movies');
  if (mi >= 0) {
    const after = segs.slice(mi + 1);
    // the slug (2nd segment) is the city name; the 1st is a 3-letter code (IND, MUM, NCR)
    if (after.length >= 2 && /^[a-z][a-z-]{2,}$/.test(after[1]) && !after[1].includes('buytickets')) {
      return canonicalCity(after[1].replace(/-/g, ' '));
    }
    // '/<city>/movies/<slug>' (TicketNew) also contains 'movies' at index 1 - fall through, not a bare ''.
  }
  // TicketNew: /<cityKey>/movies/<slug>
  if (segs.length >= 2 && segs[1] === 'movies' && /^[a-z][a-z-]{2,}$/.test(segs[0])) {
    return canonicalCity(segs[0].replace(/-/g, ' '));
  }
  return '';
}

export function enforceRequestedMovieCity<T extends Record<string, any>>(
  rows: T[],
  city: string,
): { kept: T[]; dropped: number; droppedCities: Record<string, number>; examples: string[] } {
  const want = norm(canonicalCity(city) || city);
  if (!want) return { kept: rows, dropped: 0, droppedCities: {}, examples: [] };
  const wantVariants = new Set([want, ...cityVariants(city).map(norm)]);
  const kept: T[] = [];
  const droppedCities: Record<string, number> = {};
  const examples: string[] = [];
  for (const row of rows || []) {
    const src: any = row;
    const url = String(src?.sellerUrl || src?.seller_url || src?.attributes?.booking_url || src?.attributes?.movie_page_url || '');
    const rowCity = norm(movieCityFromUrl(url));
    if (!rowCity) { kept.push(row); continue; }
    if (wantVariants.has(rowCity)) { kept.push(row); continue; }
    droppedCities[rowCity] = (droppedCities[rowCity] || 0) + 1;
    if (examples.length < 4) examples.push(String(src?.title || url).slice(0, 60));
  }
  return { kept, dropped: (rows || []).length - kept.length, droppedCities, examples };
}
