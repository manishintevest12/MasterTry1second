/**
 * FILM × CITY PAGES (owner 2 Dec 2026: "ab next level seo kr do").
 *
 * The movies cluster is the site's nearest page-one win (city pages sat at position 16-21), but the long tail is
 * "«film» ticket price «city»" — the query a person types the evening they want to book. Until now there was no page
 * for it: the answer only existed inside the app after a live search.
 *
 * This module renders one page per film per movie city from the SAME live sources the app uses (BookMyShow, District,
 * TicketNew, PVR INOX, Cinepolis), with the real showtimes, real seat-class prices and the real seller comparison.
 * Honesty rules: no page is rendered without at least one real priced row, every price carries the time it was read,
 * and nothing is estimated. Pages are cached for 10 minutes and rebuilt on demand.
 */
import { runSearchPolled } from '../search/searchOrchestrator';
import { MOVIE_CITY_CONTENT } from './movieCities';
import { rememberFilm, cachedFilmPaths as sharedFilmPaths, type FilmEntry } from './filmIndex';

const ORIGIN = 'https://www.try1second.com';
const TTL_MS = 10 * 60_000;

export const FILM_CITY_SLUGS = Object.keys(MOVIE_CITY_CONTENT);

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** URL slug for a film: the same normalisation the grouping uses (presenter qualifier and format tags dropped). */
export function filmSlugOf(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\s+by\s+[a-z0-9&'. -]{2,40}$/, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(2d|3d|imax|4dx|atmos|dolby|ice|epiq|4k)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

interface FilmRow {
  seller: string;
  price: number;
  url: string | null;
  title: string;
  language: string;
  shows: { time: string; theatre: string; areas: { label: string; price: number }[] }[];
}

interface FilmPageData {
  city: string;
  citySlug: string;
  film: string;
  filmSlug: string;
  rows: FilmRow[];
  cheapest: FilmRow | null;
  dearest: number;
  readAt: string;
}

const cache = new Map<string, { at: number; data: FilmPageData | null; html: string | null }>();

const esc = (s: any) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const rupees = (n: number) => `\u20B9${Math.round(n).toLocaleString('en-IN')}`;

function priceOf(o: any): number {
  const p = (o && o.prices) || {};
  return Number(p.effectivePrice ?? p.mandatoryTotal ?? p.finalPayablePrice ?? p.price ?? 0) || 0;
}

function showsOf(o: any): FilmRow['shows'] {
  const raw = (o && o.attributes && o.attributes.showtimes) || [];
  const out: FilmRow['shows'] = [];
  for (const s of Array.isArray(raw) ? raw : []) {
    const time = String(s?.time || '').trim();
    if (!time) continue;
    const areas = (Array.isArray(s?.areas) ? s.areas : [])
      .map((a: any) => ({ label: String(a?.label || '').trim(), price: Number(a?.price) || 0 }))
      .filter((a: any) => a.label && a.price > 0)
      .sort((a: any, b: any) => a.price - b.price)
      .slice(0, 4);
    out.push({ time, theatre: String(s?.theatre || '').trim(), areas });
    if (out.length >= 8) break;
  }
  return out;
}

async function fetchFilm(citySlug: string, filmSlug: string): Promise<FilmPageData | null> {
  const city = titleCase(citySlug.replace(/-/g, ' '));
  const filmQuery = titleCase(filmSlug.replace(/-/g, ' '));
  let res: any;
  try {
    res = await runSearchPolled({ query: filmQuery, vertical: 'movies', city } as any, 20_000);
  } catch { return null; }
  const rows: FilmRow[] = [];
  for (const o of (res?.results || []) as any[]) {
    const price = priceOf(o);
    if (!(price > 0) || !o?.seller) continue;
    const slug = filmSlugOf(String(o.title || ''));
    // Only rows for THIS film: a different title means the source answered with its own catalogue.
    if (slug && slug !== filmSlug && !slug.startsWith(filmSlug) && !filmSlug.startsWith(slug)) continue;
    rows.push({
      seller: String(o.seller),
      price,
      url: o.sellerUrl ? String(o.sellerUrl) : null,
      title: String(o.title || filmQuery),
      language: String(o.attributes?.language || ''),
      shows: showsOf(o),
    });
  }
  if (!rows.length) return null;
  // Cheapest row per seller (a seller can list several price bands for one film).
  const bySeller = new Map<string, FilmRow>();
  for (const r of rows) {
    const cur = bySeller.get(r.seller);
    if (!cur || r.price < cur.price) bySeller.set(r.seller, r);
  }
  const sellers = Array.from(bySeller.values()).sort((a, b) => a.price - b.price);
  return {
    city,
    citySlug,
    film: sellers[0].title || filmQuery,
    filmSlug,
    rows: sellers,
    cheapest: sellers[0] || null,
    dearest: sellers[sellers.length - 1].price,
    readAt: new Date().toISOString(),
  };
}

function html(d: FilmPageData): string {
  const path = `/movies/${d.citySlug}/${d.filmSlug}`;
  const canonical = `${ORIGIN}${path}`;
  const cheapest = d.cheapest!;
  const sellerNames = d.rows.map((r) => r.seller);
  const showBlocks = d.rows
    .filter((r) => r.shows.length)
    .map((r) => `
      <section class="card">
        <h3>${esc(r.seller)} <span class="price">${rupees(r.price)}</span></h3>
        <ul class="shows">
          ${r.shows.map((s) => `<li><strong>${esc(s.time)}</strong>${s.theatre ? ` \u00B7 ${esc(s.theatre)}` : ''}${
            s.areas.length ? ` \u00B7 ${s.areas.map((a) => `${esc(a.label)} ${rupees(a.price)}`).join(' / ')}` : ''
          }</li>`).join('')}
        </ul>
        ${r.url ? `<a class="cta" href="${esc(r.url)}" rel="nofollow sponsored noopener">Book on ${esc(r.seller)}</a>` : ''}
      </section>`)
    .join('');

  const allSame = d.dearest === cheapest.price;
  const faqs = [
    {
      q: `Where is ${d.film} cheapest in ${d.city} right now?`,
      a: `${cheapest.seller} shows the lowest price we can read for ${d.film} in ${d.city}: ${rupees(cheapest.price)}. ` +
        (d.rows.length === 1
          ? 'No other platform returned a live price for this film in this city at the time of this reading.'
          : allSame
            ? `Every platform we compared (${sellerNames.join(', ')}) lists it at the same price right now.`
            : `The other platform we compared, ${sellerNames.slice(1).join(', ')}, is priced up to ${rupees(d.dearest)} for the same film.`),
    },
    {
      q: `How much are ${d.film} ticket prices in ${d.city}?`,
      a: (allSame
        ? `Every platform we read lists ${d.film} at ${rupees(cheapest.price)} in ${d.city} right now. `
        : `The prices we read range from ${rupees(cheapest.price)} to ${rupees(d.dearest)} depending on the platform, the cinema and the seat class. `) +
        `Seat classes are priced separately inside the same hall, so compare the exact class you want, not the cinema's "from" price.`,
    },
    {
      q: `Which seat classes are available for ${d.film} in ${d.city}?`,
      a: (() => {
        const labels = new Set<string>();
        for (const r of d.rows) for (const s of r.shows) for (const a of s.areas) labels.add(a.label);
        return labels.size
          ? `The showtimes we read list these classes: ${Array.from(labels).join(', ')}. Each class carries its own price in the same show.`
          : 'The platforms we read did not publish per-class prices for this film right now; the seat map on the booking page is the final word.';
      })(),
    },
    {
      q: `When was this price read?`,
      a: `All prices on this page were read live on ${new Date(d.readAt).toUTCString()}. Ticket prices change through the day, so the booking platform's checkout is always the final price.`,
    },
  ];

  const ld: any[] = [
    {
      '@context': 'https://schema.org',
      '@type': 'Movie',
      name: d.film,
      inLanguage: 'en-IN',
      url: canonical,
      ...(d.rows.some((r) => r.language) ? { inLanguage: d.rows.find((r) => r.language)!.language } : {}),
      aggregateOffer: {
        '@type': 'AggregateOffer',
        priceCurrency: 'INR',
        lowPrice: cheapest.price,
        highPrice: d.dearest,
        offerCount: d.rows.length,
        availability: 'https://schema.org/InStock',
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: 'Movies', item: `${ORIGIN}/movies` },
        { '@type': 'ListItem', position: 3, name: d.city, item: `${ORIGIN}/movies/${d.citySlug}` },
        { '@type': 'ListItem', position: 4, name: d.film, item: canonical },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqs.map((f) => ({
        '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    },
  ];

  const title = `${d.film} Ticket Price in ${d.city} \u2014 ${rupees(cheapest.price)} on ${cheapest.seller} | Try1Second`;
  const description = `${d.film} ticket prices in ${d.city} compared live across ${sellerNames.join(', ')}. ` +
    `Cheapest right now ${rupees(cheapest.price)} on ${cheapest.seller}, showtimes and seat classes included.`;

  return `<!doctype html>
<html lang="en-IN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<link rel="canonical" href="${esc(canonical)}" />
<meta name="robots" content="index,follow,max-image-preview:large" />
<meta property="og:type" content="video.movie" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:url" content="${esc(canonical)}" />
<meta property="og:locale" content="en_IN" />
<meta name="twitter:card" content="summary_large_image" />
${ld.map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`).join('\n')}
<style>
:root{--ink:#0f172a;--muted:#64748b;--line:#e2e8f0;--brand:#ea580c;--green:#047857;--bg:#f8fafc}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:var(--ink);background:var(--bg);line-height:1.55}
header{display:flex;align-items:center;gap:12px;padding:14px 18px;background:#fff;border-bottom:1px solid var(--line)}
.brand{font-weight:900;color:var(--ink);text-decoration:none}
.brand span{color:var(--brand)}
nav{margin-left:auto;display:flex;gap:14px;font-size:14px}
nav a{color:var(--muted);text-decoration:none}
main{max-width:820px;margin:0 auto;padding:22px 16px 40px}
h1{font-size:26px;line-height:1.25;margin:6px 0 8px}
h2{font-size:19px;margin:26px 0 10px}
h3{font-size:15px;margin:0 0 8px;display:flex;justify-content:space-between;gap:10px}
.lead{color:var(--muted);margin:0 0 14px}
.hero{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px;margin:14px 0}
.hero .big{font-size:30px;font-weight:900;color:var(--green)}
.hero .who{font-size:13px;color:var(--muted)}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px;margin:12px 0}
.price{color:var(--green);font-weight:900}
.shows{margin:6px 0 0;padding-left:18px;font-size:13.5px;color:#334155}
.shows li{margin:3px 0}
.cta{display:inline-block;margin-top:10px;background:var(--brand);color:#fff;text-decoration:none;font-weight:800;font-size:13px;padding:8px 12px;border-radius:9px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:14px}
th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line)}
th{background:#f1f5f9;font-size:12.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
tr:last-child td{border-bottom:0}
details{background:#fff;border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:8px 0}
summary{font-weight:700;cursor:pointer}
.stamp{font-size:12.5px;color:var(--muted);margin-top:18px}
footer{max-width:820px;margin:0 auto;padding:0 16px 40px;color:var(--muted);font-size:13px}
footer a{color:var(--muted);margin-right:10px}
</style>
</head>
<body>
<header>
  <a class="brand" href="/">Try1<span>Second</span></a>
  <nav><a href="/movies">Movies</a><a href="/movies/${esc(d.citySlug)}">${esc(d.city)} cinemas</a><a href="/guides">Guides</a></nav>
</header>
<main>
  <p class="lead">Live price comparison \u00B7 ${esc(d.city)}</p>
  <h1>${esc(d.film)} ticket price in ${esc(d.city)}</h1>
  <div class="hero">
    <div class="big">${rupees(cheapest.price)}</div>
    <div class="who">cheapest ticket we can read right now \u00B7 ${esc(cheapest.seller)}${
      d.rows.length > 1 ? ` \u00B7 ${d.rows.length} platforms compared` : ''
    }</div>
  </div>
  <p class="lead">We ask every booking platform that sells ${esc(d.film)} in ${esc(d.city)} at the same moment and list what each one charges. ${esc(d.film)} is listed at ${rupees(cheapest.price)} on ${esc(cheapest.seller)}${
    d.rows.length > 1
      ? (d.dearest === cheapest.price
          ? `, the same price on every platform we compared`
          : `, against ${rupees(d.dearest)} on ${esc(d.rows[d.rows.length - 1].seller)}`)
      : ''
  }.</p>

  <h2>Platform prices for ${esc(d.film)} in ${esc(d.city)}</h2>
  <table>
    <thead><tr><th>Platform</th><th>Price</th><th>Book</th></tr></thead>
    <tbody>
      ${d.rows.map((r) => `<tr><td>${esc(r.seller)}</td><td><strong>${rupees(r.price)}</strong></td><td>${
        r.url ? `<a href="${esc(r.url)}" rel="nofollow sponsored noopener">Open</a>` : '\u2014'
      }</td></tr>`).join('')}
    </tbody>
  </table>

  ${showBlocks ? `<h2>Showtimes and seat classes we read</h2>${showBlocks}` : ''}

  <h2>Questions about ${esc(d.film)} tickets in ${esc(d.city)}</h2>
  ${faqs.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}

  <p class="stamp">Prices read live on ${esc(new Date(d.readAt).toUTCString())}. Ticket prices move through the day and the
  booking platform's checkout is always the final price. Try1Second compares; the sale belongs to the platform you choose.</p>

  <p><a class="cta" href="/movies/${esc(d.citySlug)}">All films in ${esc(d.city)}</a></p>
</main>
<footer>
  <p><a href="/">Compare prices</a><a href="/movies">Movies</a><a href="/guides">Guides</a><a href="/about">About</a><a href="/contact">Contact</a></p>
</footer>
</body>
</html>`;
}

/** Full HTML for a film page, or null when no platform priced this film in this city (never a thin page). */
export async function renderFilmPage(citySlugRaw: string, filmSlugRaw: string): Promise<string | null> {
  const citySlug = String(citySlugRaw || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  const filmSlug = filmSlugOf(String(filmSlugRaw || '').replace(/-/g, ' '));
  if (!citySlug || !filmSlug) return null;
  // Any real city slug is allowed: the honest gate is the price itself (a page is only rendered when at least one
  // platform really priced the film there), so a city like Indore is covered even though it is not one of the twelve
  // hand-written movie markets.
  if (!/^[a-z][a-z-]{2,}$/.test(citySlug)) return null;
  const key = `${citySlug}|${filmSlug}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.html;
  const data = await fetchFilm(citySlug, filmSlug);
  const out = data ? html(data) : null;
  cache.set(key, { at: Date.now(), data, html: out });
  if (data && out && data.cheapest) {
    rememberFilm({
      path: `/movies/${data.citySlug}/${data.filmSlug}`,
      citySlug: data.citySlug,
      filmSlug: data.filmSlug,
      film: data.film,
      readAt: data.readAt,
      cheapest: data.cheapest.price,
      seller: data.cheapest.seller,
    });
  }
  return out;
}

export { sharedFilmPaths as cachedFilmPaths };
export type { FilmEntry };
