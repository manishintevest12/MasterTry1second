/**
 * LIVE SELLER OFFERS - real coupons and offers read from the partner's own public page, right now.
 *
 * OWNER 4 Dec (screenshot of the movie exit sheet): "coupon and offer yaha aana chaiye, no extra offer is running
 * likha ni aana chaiye kyunki sites pr offer aur coupon hai, real time coupon and offer v dikhao".
 *
 * The sheet only knew offers that happened to be stored in our deals table, and the movie sellers (BookMyShow,
 * District, TicketNew) had none stored - so a seller actually running bank offers and promo codes was described as
 * running nothing. This module reads each seller's own public offers page and turns what it publishes into the same
 * deal rows the sheet already renders.
 *
 * Rules kept:
 *  - Only what the page says. No invented code, no invented discount: a title with no figure carries no figure.
 *  - A short shared cache (15 min) so a seller page is not hammered per tap; a failed fetch adds nothing.
 *  - This module can only ADD offers. It never supports a claim that a seller has none.
 */
import { cffiFetch } from '../common/curlCffiFetch';
import { cacheGet, cachePut } from '../common/cache';
import { log } from '../common/logger';
import { merchantKeyOf } from './deals';

export interface LiveOffer {
  merchant_key: string;
  merchant_name: string;
  kind: 'coupon' | 'bank_offer' | 'cashback' | 'sale';
  vertical: string;
  title: string;
  description: string | null;
  code: string | null;
  discount_text: string | null;
  terms: string | null;
  dest_url: string;
  valid_till: string | null;
  source: 'live_page';
}

/** Each seller's own offers page, and the vertical the row belongs to. */
const PAGES: { key: string; name: string; url: string; vertical: string }[] = [
  { key: 'bookmyshow', name: 'BookMyShow', url: 'https://in.bookmyshow.com/offers', vertical: 'movies' },
  { key: 'district', name: 'District by Zomato', url: 'https://www.district.in/offers', vertical: 'movies' },
  { key: 'ticketnew', name: 'TicketNew', url: 'https://www.ticketnew.com/Offers', vertical: 'movies' },
  { key: 'paytm', name: 'Paytm', url: 'https://paytm.com/offers', vertical: 'movies' },
];

const TTL_SEC = 15 * 60;
const keyOf = (k: string) => `seller:offers:${k}`;

const strip = (s: string): string => String(s || '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&#39;|&rsquo;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/\s+/g, ' ')
  .trim();

/** "Get 20% off up to Rs 150" -> "20% off". Nothing invented when the page states no figure. */
export function discountFrom(title: string): string | null {
  const pct = title.match(/(\d{1,2})\s*%\s*(?:off|cashback|instant discount)/i);
  if (pct) return `${pct[1]}% off`;
  const flat = title.match(/(?:rs\.?|\u20b9)\s*(\d{2,5})\s*(?:off|cashback)/i);
  if (flat) return `\u20b9${flat[1]} off`;
  if (/buy\s*1\s*get\s*1|bogo/i.test(title)) return 'Buy 1 Get 1';
  if (/free\s+(?:ticket|movie)/i.test(title)) return 'Free ticket';
  return null;
}

/** A promo code the page actually prints. */
export function codeFrom(text: string): string | null {
  const m = String(text || '').match(/\b(?:code|coupon|promo)[:\s]+([A-Z0-9]{4,16})\b/i);
  if (!m) return null;
  const code = m[1];
  if (/^(HTTP|HTML|JSON|OFFER|OFFERS|BOOK|SHOW|MOVIE|TERMS|INDIA)$/i.test(code)) return null;
  return code;
}

/** Parse one offers page into rows. Titles come from the page's own offer links and headings. */
export function parseOfferPage(html: string, page: { key: string; name: string; url: string; vertical: string }): LiveOffer[] {
  const out: LiveOffer[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const title = strip(raw).slice(0, 160);
    if (title.length < 12) return;
    if (/^(offers?|all offers|view all|see all|home|login|sign in)$/i.test(title)) return;
    if (!/(off|discount|cashback|coupon|code|save|deal|combo|free)/i.test(title)) return;
    const dedupe = title.toLowerCase();
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    const code = codeFrom(title);
    out.push({
      merchant_key: page.key,
      merchant_name: page.name,
      kind: code ? 'coupon' : /cashback/i.test(title) ? 'cashback' : /bank|card|hdfc|icici|sbi|axis|kotak/i.test(title) ? 'bank_offer' : 'sale',
      vertical: page.vertical,
      title,
      description: null,
      code,
      discount_text: discountFrom(title),
      terms: null,
      dest_url: page.url,
      valid_till: null,
      source: 'live_page',
    });
  };

  const anchors = html.match(/<a\b[^>]*>([\s\S]{0,600}?)<\/a>/gi) || [];
  for (const a of anchors) push(a);
  const heads = html.match(/<h[23]\b[^>]*>([\s\S]{0,300}?)<\/h[23]>/gi) || [];
  for (const h of heads) push(h);
  return out.slice(0, 12);
}

async function fetchPage(page: { key: string; name: string; url: string; vertical: string }): Promise<LiveOffer[]> {
  const cached = await cacheGet<LiveOffer[]>(keyOf(page.key));
  if (cached.value && Array.isArray(cached.value)) return cached.value;
  try {
    const r = await cffiFetch(page.url, { impersonate: 'chrome', timeoutMs: 12_000, headers: { Accept: 'text/html,application/xhtml+xml' } });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const rows = parseOfferPage(r.body || '', page);
    cachePut(keyOf(page.key), rows, TTL_SEC, TTL_SEC);
    log.info('Offers', 'live seller offers read', { seller: page.key, rows: rows.length });
    return rows;
  } catch (e: any) {
    log.warn('Offers', 'live seller offers unavailable', { seller: page.key, error: String(e?.message || e).slice(0, 100) });
    return [];
  }
}

/** Live offers for one seller name ("BookMyShow", "District by Zomato (Paytm)"). */
export async function liveOffersFor(seller: string): Promise<LiveOffer[]> {
  const key = merchantKeyOf(seller);
  const lower = String(seller || '').toLowerCase();
  const page = PAGES.find((p) => p.key === key) || PAGES.find((p) => lower.includes(p.key));
  if (!page) return [];
  return fetchPage(page);
}

/** Every seller we can read live, for the admin view. */
export async function liveOffersAll(): Promise<{ seller: string; rows: number }[]> {
  const out: { seller: string; rows: number }[] = [];
  for (const p of PAGES) out.push({ seller: p.key, rows: (await fetchPage(p)).length });
  return out;
}
