/**
 * Price Lens: paste ANY product link -> find the same product's cheapest price across sites.
 *
 * Honest by construction (no-fabrication rule):
 *  - The product title comes ONLY from the page the user pasted (JSON-LD / og:title / <title>)
 *    or, if that page is bot-gated, from the words in the URL slug itself.
 *  - Prices come ONLY from the real /api/search pipeline. This module never invents a price.
 *  - The pasted page's own price (when it publishes one) is reported separately as "pagePrice".
 */
import * as cheerio from 'cheerio';
import { cffiFetch } from '../common/curlCffiFetch';

export interface LinkProduct {
  title: string | null;
  titleSource: 'json-ld' | 'og' | 'page-title' | 'url-slug' | 'none';
  merchant: string;            // "Amazon India", "Flipkart", or the bare domain
  domain: string;
  pagePrice: number | null;    // price the pasted page itself shows, when it publishes one
  image: string | null;
  fetchStatus: 'ok' | 'blocked' | 'failed' | 'skipped';
}

const MERCHANTS: Array<[RegExp, string]> = [
  [/(^|\.)amazon\.(in|com)$/, 'Amazon India'],
  [/(^|\.)flipkart\.com$/, 'Flipkart'],
  [/(^|\.)myntra\.com$/, 'Myntra'],
  [/(^|\.)ajio\.com$/, 'Ajio'],
  [/(^|\.)tatacliq\.com$/, 'Tata CLiQ'],
  [/(^|\.)shopsy\.in$/, 'Shopsy'],
  [/(^|\.)digihaat\.in$/, 'DigiHaat'],
  [/(^|\.)nykaa\.com$/, 'Nykaa'],
  [/(^|\.)croma\.com$/, 'Croma'],
  [/(^|\.)reliancedigital\.in$/, 'Reliance Digital'],
  [/(^|\.)snapdeal\.com$/, 'Snapdeal'],
  [/(^|\.)jiomart\.com$/, 'JioMart'],
  [/(^|\.)lenskart\.com$/, 'Lenskart'],
  [/(^|\.)bigbasket\.com$/, 'BigBasket'],
  [/(^|\.)blinkit\.com$/, 'Blinkit'],
  [/(^|\.)zeptonow\.com$/, 'Zepto'],
  [/(^|\.)swiggy\.com$/, 'Swiggy'],
  [/(^|\.)buyhatke\.com$/, 'BuyHatke'],
  [/(^|\.)pricehistory\.app$/, 'PriceHistory'],
];

/** Blocks localhost / private / link-local / metadata hosts so the lens can't be used to probe our network. */
export function isSafePublicUrl(raw: string): { ok: boolean; url?: URL; reason?: string } {
  let u: URL;
  try { u = new URL(String(raw).trim()); } catch { return { ok: false, reason: 'Not a valid link' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'Only http(s) links are supported' };
  if (u.username || u.password) return { ok: false, reason: 'Links with credentials are not allowed' };
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return { ok: false, reason: 'That host is not allowed' };
  if (/^\[/.test(h) || h.includes(':')) return { ok: false, reason: 'IPv6 hosts are not allowed' };
  const ip = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224) {
      return { ok: false, reason: 'Private network addresses are not allowed' };
    }
  }
  if (u.href.length > 2000) return { ok: false, reason: 'Link is too long' };
  return { ok: true, url: u };
}

/** First link inside free text, e.g. a "share" blurb: "Check this out https://dl.flipkart.com/s/abc". */
export function extractUrl(text: string): string | null {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[),.;]+$/, '') : null;
}

export function merchantFor(host: string): string {
  const h = host.replace(/^www\./, '').toLowerCase();
  for (const [re, name] of MERCHANTS) if (re.test(h)) return name;
  return h;
}

const JUNK_SLUG = /^(dp|gp|p|product|products|item|itm|buy|pd|shop|s|ip|sku|b0[a-z0-9]{8}|[a-z]{0,3}\d[a-z0-9]{6,})$/i;

/** Readable product words from a URL path, e.g. /Apple-iPhone-17-Black-256-GB/p/itm123 -> "Apple iPhone 17 Black 256 GB". */
export function titleFromSlug(u: URL): string | null {
  const segs = decodeURIComponent(u.pathname).split('/').filter(Boolean);
  let best = '';
  for (const seg of segs) {
    const words = seg.replace(/\.(html?|php|aspx?)$/i, '').split(/[-_+]+/).filter(Boolean);
    const good = words.filter((w) => !JUNK_SLUG.test(w) && !/^\d{8,}$/.test(w));
    if (good.length >= 2 && good.join(' ').length > best.length) best = good.join(' ');
  }
  best = best.replace(/\s+/g, ' ').trim();
  // Tracker slugs: "flipkart apple iphone 17 black 256 gb price in india 2 224849352"
  if (/(^|\.)(buyhatke|pricehistory)\./i.test(u.hostname) || /\bprice in india\b/i.test(best)) {
    best = best
      .replace(/^(amazon|flipkart|myntra|ajio|tata cliq|tatacliq|shopsy|nykaa|croma|snapdeal|jiomart)\s+/i, '')
      .replace(/\s+price in india.*$/i, '')
      .replace(/\s+\d{0,3}\s*\d{6,}$/i, '')
      .trim();
  }
  return best.length >= 4 ? best.slice(0, 160) : null;
}

/**
 * OWNER 9 Dec ("link paste karne par unavailable aata hai, jabki naam link me hi hota hai"): a merchant page that
 * blocks our read still names the product in its own URL path. This derives that name for a search fallback:
 *   flipkart.com/apple-iphone-15-green-128-gb/p/itm6a3d2f1c9b8e7 -> "apple iphone 15 green 128 gb"
 *   amazon.in/Apple-iPhone-15-128GB-Blue/dp/B0CHX1W1XY       -> "apple iphone 15 128gb blue"
 *   reliancedigital.in/.../apple-iphone-15-128-gb-green-494636317 -> "apple iphone 15 128 gb green"
 * Model numbers and capacities (15, 128gb, 128 gb) are kept; marketplace ids (itm..., B0..., long digits) and path
 * noise (dp, gp, prn, prid, ref, sr, p, item) are dropped. Returns null when the path carries no real name, so the
 * caller can stay honest instead of guessing.
 */
const SLUG_PATH_NOISE = /^(dp|gp|p|prn|prid|ref|sr|itm|item|items|product|products|detail|details|buy|shop|store|pd|sku|ip|s|c|in|en|www|index|search|results?)$/i;
export function slugSearchQuery(rawUrl: string): string | null {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return null; }
  let best = '';
  for (const seg of decodeURIComponent(u.pathname).split('/').filter(Boolean)) {
    const clean = seg.replace(/\.(html?|php|aspx?|json)$/i, '');
    // Pure marketplace ids carry no product words: itm6a3d2f1c9b8e7, b0chx1w1xy, 494636317, 8901234567890.
    if (/^\d{5,}$/.test(clean)) continue;
    if (/^[a-z]?\d[0-9a-z]{5,}$/i.test(clean) && !/[a-z]{4,}/i.test(clean)) continue;
    const words = clean
      .split(/[-_+]+/)
      .filter((w) => w && !SLUG_PATH_NOISE.test(w) && !JUNK_SLUG.test(w) && !/^\d{6,}$/.test(w));
    if (words.length < 2) continue;
    const cand = words.join(' ').replace(/\s+/g, ' ').trim();
    if (cand.length > best.length) best = cand;
  }
  if (!best) return null;
  best = stripComparisonBoilerplate(best).replace(/\s+/g, ' ').trim();
  return best.length >= 4 ? best.slice(0, 120) : null;
}

/**
 * Price-tracker / comparison sites wrap the real product name:
 *   "Price History of Apple iPhone 17 (Black, 256 GB) from Flipkart 2_224849352"
 *   "Apple iPhone 17 Price in India - Buy at Rs 86,999 | BuyHatke"
 * Keep only the product name so the search uses the product, not the tracker's words.
 */
export function stripComparisonBoilerplate(t: string): string {
  let x = String(t || '').trim();
  x = x.replace(/^(price\s+history|price\s+tracker|price\s+comparison|compare\s+prices?)\s+(of|for)\s+/i, '');
  x = x.replace(/\s+from\s+(amazon(\.in)?|flipkart|myntra|ajio|tata\s?cliq|shopsy|nykaa|croma|reliance\s?digital|snapdeal|jiomart)\b.*$/i, '');
  x = x.replace(/\s*[|\u2013\u2014-]\s*(buyhatke|pricehistory\.app|pricebefore|smartprix|91mobiles|pricetree|mysmartprice|compareraja|desidime)[^|]*$/i, '');
  x = x.replace(/\s+price\s+in\s+india\b.*$/i, '');
  x = x.replace(/\s+(online\s+)?(price|prices)\s*(history|tracker|drop|comparison)?\s*$/i, '');
  return x.replace(/\s+/g, ' ').trim();
}

/** Cleans store boilerplate off a page title: "Buy X Online at Best Price | Amazon.in" -> "X". */
export function cleanTitle(t: string): string {
  return stripComparisonBoilerplate(t)
    .replace(/\s*[|\u2013\u2014-]\s*(amazon\.in|flipkart\.com|myntra|ajio|tata ?cliq|shopsy|nykaa|croma|reliance digital|snapdeal|jiomart|lenskart|bigbasket|blinkit)[^|]*$/i, '')
    .replace(/^(buy|shop)\s+/i, '')
    .replace(/\s+(online|at best price|best price)\b.*$/i, '')
    .replace(/\s*:\s*amazon\.in.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function priceNum(v: unknown): number | null {
  const n = Math.round(parseFloat(String(v ?? '').replace(/[^\d.]/g, '')));
  return Number.isFinite(n) && n > 0 && n < 100_000_000 ? n : null;
}

/**
 * Marketplace titles are keyword-stuffed ("boAt Airdopes 141/8, Low Latency, ENx Tech, 42HRS Battery ...").
 * The product identity is the part before the first marketing comma; keep brand + model + a capacity/variant in parens.
 */
/**
 * Normalise what the user TYPES into a query the sources can actually match (owner 27 Oct:
 * "product naam daalo to kuch nahi aata"). Two passes:
 *   1. spoken brand joins  ("i phone 18" -> "iphone 18", "one plus 15" -> "oneplus 15",
 *      "mac book air" -> "macbook air") — listings write the brand as one word;
 *   2. shopping filler removed    ("buy", "price of", "online", "best", "india"...) so the
 *      remaining words are the product identity the shop indexes.
 * Typed product names only — pasted product titles keep their exact words.
 */
const TYPED_FILLER = /^(buy|purchase|price|prices|cost|rate|rates|best|cheapest|lowest|online|new|latest|original|genuine|offer|offers|deal|deals|sale|flipkart|amazon|myntra|ajio|shopsy|india|in)$/i;

export function normalizeTypedProductQuery(t: string): string {
  let out = String(t || '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  out = normalizeBrandSpelling(out);
  // Strip shopping filler anywhere in the phrase, but never leave it empty.
  const kept = out.split(' ').filter((w) => w && !TYPED_FILLER.test(w.replace(/[^a-z0-9]/gi, '')));
  const joined = kept.join(' ').replace(/\s+/g, ' ').trim();
  return joined || out;
}

import { normalizeBrandSpelling } from './sameProduct';

export function searchableTitle(t: string): string {
  const paren = t.match(/\(([^)]{2,40})\)/);
  const noParen = t.replace(/\([^)]*\)/g, ' ');
  let head = noParen.split(/\s*[,|]\s*|\s+-\s+|\s+with\s+/i)[0].replace(/\/(\d+)\b/g, '').replace(/\s+/g, ' ').trim();
  const words = head.split(' ');
  if (words.length > 8) head = words.slice(0, 8).join(' ');
  // keep storage/variant info (e.g. "Black, 256 GB") only when it carries a capacity, which is part of identity
  const cap = paren && /\d+\s?(gb|tb|ml|l|kg|g)\b/i.test(paren[1]) ? ` ${paren[1].match(/\d+\s?(gb|tb|ml|l|kg|g)\b/i)![0].replace(/\s+/, '')}` : '';
  return (head + cap).trim() || t.slice(0, 80);
}


/**
 * Amazon (and some others) serve browserless agents a SHORT <title> ("iPhone 17 Pro")
 * while the full variant name lives in meta[name=description]
 * ("Apple iPhone 17 Pro 512 GB: 15.93 cm ..."). Storage capacity is part of the
 * product identity, so when the resolved title has none but the description head
 * does (and the head contains every word of the short title), promote the head.
 */
export function recoverCapacityFromDescription(title: string, desc: string | null | undefined): string | null {
  const CAP = /\b\d+(?:\.\d+)?\s?(gb|tb)\b/i;
  if (!title || !desc || CAP.test(title)) return null;
  if (!CAP.test(desc)) return null;
  const head = String(desc).split(/\s*[:|]\s*|\s+with\s+/i)[0].replace(/\s+/g, ' ').trim();
  if (!CAP.test(head) || head.length > 90) return null;
  const titleWords = title.toLowerCase().replace(/[^a-z0-9]/g, '');
  const headWords = head.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!titleWords || !headWords.includes(titleWords)) return null;
  return head;
}

/** A "title" that is only the merchant/domain name is a bot wall (e.g. Amazon's interstitial <title>Amazon.in</title>), not a product. */
export function isMerchantNameTitle(title: string | null, domain: string, merchant: string): boolean {
  if (!title) return false;
  const plain = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  return plain(title) === plain(domain) || plain(title) === plain(merchant);
}

/** A "title" that is the merchant's storefront/homepage ("Online Fashion & Lifestyle Shopping...", "Groceries, Fruits...") is not a product. */
const STOREFRONT_RE = /\b(online (shopping|store|fashion|grocery|shopping site)|shopping (online|for )|official (site|website|store)|home ?page|buy .* online at)\b/i;
export function isStorefrontTitle(title: string | null): boolean {
  if (!title) return false;
  return STOREFRONT_RE.test(title.trim());
}

/** A "title" that is one generic shelf word ("Products", "Search", "Store") is a bot wall /
 * category shell, not a product — reject it so the URL-slug fallback can supply the real name. */
const GENERIC_TITLE_RE = /^(products?|shop|store|search|search results|buy online|online store|best sellers?|deals?|all products?|cart|checkout|home)$/i;
export function isGenericTitle(title: string | null): boolean {
  return !!title && GENERIC_TITLE_RE.test(title.trim());
}

/** A "title" that is an error/interstitial page (503, Access Denied, Just a moment, ...) is a bot wall, not a product. */
const ERROR_TITLE_RE =
  /(^|\b)(service unavailable|temporarily unavailable|access denied|forbidden|page not found|just a moment|unusual traffic|robot check|are you a human|human verification|error\s*(40[034]|50[023])?|40[034]|50[023]|429)(\b|$)/i;
export function isErrorPageTitle(title: string | null): boolean {
  if (!title) return false;
  return ERROR_TITLE_RE.test(title.trim()) || /^\d{3}(\s*[-:]?\s*\w+)?$/.test(title.trim());
}

/** Pure HTML parser (exported for tests): JSON-LD Product > og:title > <title>. */
export function parseProductHtml(html: string): Pick<LinkProduct, 'title' | 'titleSource' | 'pagePrice' | 'image'> {
  const $ = cheerio.load(html);
  let title: string | null = null;
  let titleSource: LinkProduct['titleSource'] = 'none';
  let pagePrice: number | null = null;
  let image: string | null = null;

  $('script[type="application/ld+json"]').each((_, el) => {
    if (title) return;
    try {
      const data = JSON.parse($(el).contents().text());
      const nodes: any[] = Array.isArray(data) ? data : data?.['@graph'] ? data['@graph'] : [data];
      for (const n of nodes) {
        const type = Array.isArray(n?.['@type']) ? n['@type'] : [n?.['@type']];
        if (type.includes('Product') && n.name) {
          title = cleanTitle(String(n.name));
          titleSource = 'json-ld';
          const offer = Array.isArray(n.offers) ? n.offers[0] : n.offers;
          pagePrice = priceNum(offer?.price ?? offer?.lowPrice);
          const img = Array.isArray(n.image) ? n.image[0] : n.image;
          image = typeof img === 'string' && img.startsWith('https://') ? img : null;
          break;
        }
      }
    } catch { /* malformed JSON-LD: try the next block */ }
  });

  if (!title) {
    const og = $('meta[property="og:title"]').attr('content');
    if (og && og.trim().length > 3) { title = cleanTitle(og); titleSource = 'og'; }
  }
  if (!title) {
    const t = $('title').first().text();
    if (t && t.trim().length > 3) { title = cleanTitle(t); titleSource = 'page-title'; }
  }
  // Capacity recovery: short bot-wall titles ("iPhone 17 Pro") get their variant back
  // from the page description ("Apple iPhone 17 Pro 512 GB: ...") so a 512 GB link
  // can never be compared as a 256 GB listing.
  if (title) {
    const desc = $('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '';
    const recovered = recoverCapacityFromDescription(title, desc);
    if (recovered) title = cleanTitle(recovered);
  }
  if (!pagePrice) pagePrice = priceNum($('meta[property="product:price:amount"]').attr('content') || $('meta[property="og:price:amount"]').attr('content'));
  if (!image) {
    const ogi = $('meta[property="og:image"]').attr('content');
    image = ogi && ogi.startsWith('https://') ? ogi : null;
  }
  // A page title that is clearly a bot wall is not a product.
  if (title && /(access denied|robot check|captcha|just a moment|attention required|are you a human|request blocked)/i.test(title)) {
    return { title: null, titleSource: 'none', pagePrice: null, image: null };
  }
  return { title, titleSource, pagePrice, image };
}


/** Amazon fronts repeated browserless hits with an Imperva bm-verify interstitial whose
 * <title> is just "Amazon.in". Follow the meta-refresh verification URL with the same
 * cookie jar (same trick as the ecommerce worker) to load the real product page. */
async function amazonBounceFetch(url: string): Promise<string | null> {
  const r1: any = await cffiFetch(url, { impersonate: 'chrome', timeoutMs: 18_000, returnCookies: true });
  let body = r1?.body;
  let jar = r1?.cookies;
  for (let hop = 0; hop < 2; hop++) {
    if (!(body && body.includes('bm-verify'))) break;
    const m = String(body).match(/URL='([^']+)'/);
    if (!m) break;
    const v = m[1].startsWith('/') ? new URL(m[1], url).href : m[1];
    await new Promise((res) => setTimeout(res, 1200));
    const r2: any = await cffiFetch(v, { impersonate: 'chrome', cookies: jar, returnCookies: true, timeoutMs: 22_000 });
    body = r2?.body; jar = r2?.cookies;
  }
  return body && body.includes('bm-verify') ? null : (body || null);
}

/** Resolve a pasted link to a product. Never throws; reports how much it could honestly learn. */
/**
 * OWNER 5 Dec (production SlowRequest: `POST /api/product-page -> 200 in 13287 ms`, loop lag
 * 0 ms): the handler waits on the merchant's own page, which is honest work, but the same link
 * was re-fetched every time the visitor went back and reopened it. A readable result is memoised
 * for 10 minutes, so a repeat view is instant. Failures are never memoised - a blocked page is a
 * fact about that moment, not about the product.
 */
const linkMemo = new Map<string, { at: number; value: LinkProduct }>();
const LINK_MEMO_MS = 10 * 60_000;
const LINK_MEMO_MAX = 300;

export async function resolveProductFromLink(rawUrl: string): Promise<LinkProduct> {
  const safe = isSafePublicUrl(rawUrl);
  if (!safe.ok || !safe.url) {
    return { title: null, titleSource: 'none', merchant: '', domain: '', pagePrice: null, image: null, fetchStatus: 'skipped' };
  }
  const u = safe.url;
  const memoKey = u.href;
  const memoHit = linkMemo.get(memoKey);
  if (memoHit && Date.now() - memoHit.at < LINK_MEMO_MS) return memoHit.value;
  const domain = u.hostname.replace(/^www\./, '');
  const merchant = merchantFor(u.hostname);
  const slugTitle = titleFromSlug(u);

  let parsed: ReturnType<typeof parseProductHtml> = { title: null, titleSource: 'none', pagePrice: null, image: null };
  let fetchStatus: LinkProduct['fetchStatus'] = 'failed';
  const isAmazon = /(^|\.)amazon\.[a-z.]+$/i.test(u.hostname);
  try {
    if (isAmazon) {
      const body = await amazonBounceFetch(u.href);
      if (body) {
        parsed = parseProductHtml(body.slice(0, 3_000_000));
        fetchStatus = 'ok';
      } else {
        fetchStatus = 'blocked';
      }
    } else {
      const res = await cffiFetch(u.href, {
        impersonate: 'chrome',
        timeoutMs: 12_000,
        headers: { 'Accept-Language': 'en-IN,en;q=0.9', Accept: 'text/html,application/xhtml+xml' },
      });
      if (res.status >= 200 && res.status < 300 && res.body) {
        parsed = parseProductHtml(res.body.slice(0, 3_000_000));
        fetchStatus = 'ok';
      } else {
        fetchStatus = res.status === 403 || res.status === 429 || res.status === 503 ? 'blocked' : 'failed';
      }
    }
  } catch { fetchStatus = 'failed'; }

  // A "title" that is an error page (503 / Access Denied / Just a moment) is a bot wall too.
  if (isErrorPageTitle(parsed.title)) {
    parsed = { title: null, titleSource: 'none', pagePrice: null, image: null };
    if (fetchStatus === 'ok') fetchStatus = 'blocked';
  }

  // A "title" that is only the merchant/domain name, or one generic shelf word
  // (Flipkart serves <title>Products</title> to gated agents), is a bot wall:
  // fall back to the URL slug, which still carries the product's own words.
  if (isMerchantNameTitle(parsed.title, domain, merchant) || isGenericTitle(parsed.title)) {
    parsed = { title: null, titleSource: 'none', pagePrice: null, image: null };
    if (fetchStatus === 'ok') fetchStatus = 'blocked';
  }

  // Page title wins; when the site is bot-gated the product words in the URL are still the user's own input.
  const remember = (v: LinkProduct): LinkProduct => {
    if (linkMemo.size >= LINK_MEMO_MAX) {
      const oldest = [...linkMemo.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50);
      for (const [k] of oldest) linkMemo.delete(k);
    }
    linkMemo.set(memoKey, { at: Date.now(), value: v });
    return v;
  };
  if (parsed.title) return remember({ ...parsed, title: parsed.title, merchant, domain, fetchStatus });
  if (slugTitle) return remember({ title: slugTitle, titleSource: 'url-slug', merchant, domain, pagePrice: null, image: null, fetchStatus });
  return { title: null, titleSource: 'none', merchant, domain, pagePrice: null, image: null, fetchStatus };
}
