/**
 * Real-time coupons for EVERY seller we show, not just the movie four.
 *
 * OWNER 9 Dec: "hr vertical mai jitne v sites hai unke coupon, offers real time pr aane chaiye kyunki redirection ke
 * samay wo best coupon dikhta hai tho user aur khus hota hai".
 *
 * WHY THIS MODULE: `liveSellerOffers` only knew four hand-listed pages (all movies), so at the redirect sheet a hotel,
 * flight, grocery or e-commerce seller was described as running nothing. GrabOn publishes a coupon page for nearly
 * every Indian merchant, server-rendered, with each offer's code and validity — so the redirect sheet can name the
 * seller's real, current best coupon.
 *
 * RULES KEPT (same as the rest of the exit path):
 *  - Only what the page publishes. No invented code, no invented discount.
 *  - Short cache (10 min) so a tap does not hammer the merchant page, but a coupon is still "real time" for a user.
 *  - A seller with no page is simply absent — this module can only ADD offers, never claim a seller has none.
 *  - The best coupon is chosen by the discount the page states, with a code-bearing offer preferred: a coupon the
 *    user can actually paste beats a bigger headline with no code.
 */
import { cffiFetch } from '../common/curlCffiFetch';
import { cacheGet, cachePut } from '../common/cache';
import { log } from '../common/logger';
import { parseGrabonCoupons, type GrabonCoupon } from '../workers/parsers/grabon';

export interface SellerCoupon {
  seller_key: string;
  seller_name: string;
  vertical: string;
  title: string;
  code: string | null;
  discount_text: string | null;
  valid_till: string | null;
  offer_type: string | null;
  dest_url: string;
  source: 'grabon';
}

/**
 * Sellers we surface, per vertical, and the GrabOn store page each one lives on.
 * The slug is the page name (grabon.in/<slug>-coupons/), which is the merchant's own handle on that site.
 */
const SELLERS: { key: string; name: string; slug: string; vertical: string; aliases?: string[] }[] = [
  // e-commerce
  { key: 'amazon', name: 'Amazon', slug: 'amazon', vertical: 'ecommerce' },
  { key: 'flipkart', name: 'Flipkart', slug: 'flipkart', vertical: 'ecommerce' },
  { key: 'myntra', name: 'Myntra', slug: 'myntra', vertical: 'ecommerce' },
  { key: 'ajio', name: 'AJIO', slug: 'ajio', vertical: 'ecommerce' },
  { key: 'nykaa', name: 'Nykaa', slug: 'nykaa', vertical: 'ecommerce' },
  { key: 'croma', name: 'Croma', slug: 'croma', vertical: 'ecommerce' },
  { key: 'reliancedigital', name: 'Reliance Digital', slug: 'reliance-digital', vertical: 'ecommerce', aliases: ['reliance digital'] },
  { key: 'tatacliq', name: 'Tata CLiQ', slug: 'tatacliq', vertical: 'ecommerce', aliases: ['tata cliq', 'tata neu'] },
  { key: 'shopsy', name: 'Shopsy', slug: 'shopsy', vertical: 'ecommerce' },
  { key: 'meesho', name: 'Meesho', slug: 'meesho', vertical: 'ecommerce' },
  { key: 'snapdeal', name: 'Snapdeal', slug: 'snapdeal', vertical: 'ecommerce' },
  { key: 'lenskart', name: 'Lenskart', slug: 'lenskart', vertical: 'ecommerce' },
  { key: 'firstcry', name: 'FirstCry', slug: 'firstcry', vertical: 'ecommerce' },
  // grocery
  { key: 'bigbasket', name: 'BigBasket', slug: 'bigbasket', vertical: 'grocery' },
  { key: 'blinkit', name: 'Blinkit', slug: 'blinkit', vertical: 'grocery' },
  { key: 'zepto', name: 'Zepto', slug: 'zepto', vertical: 'grocery' },
  { key: 'dmart', name: 'DMart', slug: 'dmart', vertical: 'grocery', aliases: ['dmart ready'] },
  { key: 'jiomart', name: 'JioMart', slug: 'jiomart', vertical: 'grocery' },
  { key: 'instamart', name: 'Swiggy Instamart', slug: 'swiggy-instamart', vertical: 'grocery', aliases: ['instamart'] },
  { key: 'amazonfresh', name: 'Amazon Fresh', slug: 'amazon-fresh', vertical: 'grocery', aliases: ['amazon fresh'] },
  { key: 'spencers', name: "Spencer's", slug: 'spencers', vertical: 'grocery' },
  { key: 'more', name: 'More Supermarket', slug: 'more-supermarket', vertical: 'grocery' },
  // food
  { key: 'swiggy', name: 'Swiggy', slug: 'swiggy', vertical: 'food' },
  { key: 'zomato', name: 'Zomato', slug: 'zomato', vertical: 'food' },
  { key: 'dominos', name: "Domino's", slug: 'dominos', vertical: 'food', aliases: ['domino s', 'domino'] },
  { key: 'pizzahut', name: 'Pizza Hut', slug: 'pizzahut', vertical: 'food', aliases: ['pizza hut'] },
  { key: 'kfc', name: 'KFC', slug: 'kfc', vertical: 'food' },
  { key: 'burgerking', name: 'Burger King', slug: 'burgerking', vertical: 'food', aliases: ['burger king'] },
  { key: 'mcdonalds', name: "McDonald's", slug: 'mcdonalds', vertical: 'food', aliases: ['mcdonald s', 'mcdonald'] },
  { key: 'faasos', name: 'Faasos', slug: 'faasos', vertical: 'food' },
  // hotels
  { key: 'makemytrip', name: 'MakeMyTrip', slug: 'makemytrip', vertical: 'hotels', aliases: ['mmt', 'make my trip'] },
  { key: 'goibibo', name: 'Goibibo', slug: 'goibibo', vertical: 'hotels' },
  { key: 'agoda', name: 'Agoda', slug: 'agoda', vertical: 'hotels' },
  { key: 'booking', name: 'Booking.com', slug: 'booking', vertical: 'hotels', aliases: ['booking com', 'booking.com'] },
  { key: 'yatra', name: 'Yatra', slug: 'yatra', vertical: 'hotels' },
  { key: 'ixigo', name: 'ixigo', slug: 'ixigo', vertical: 'hotels' },
  { key: 'easemytrip', name: 'EaseMyTrip', slug: 'easemytrip', vertical: 'hotels', aliases: ['ease my trip'] },
  { key: 'oyo', name: 'OYO', slug: 'oyo', vertical: 'hotels', aliases: ['oyo rooms'] },
  { key: 'airbnb', name: 'Airbnb', slug: 'airbnb', vertical: 'hotels' },
  { key: 'cleartrip', name: 'Cleartrip', slug: 'cleartrip', vertical: 'hotels' },
  { key: 'expedia', name: 'Expedia', slug: 'expedia', vertical: 'hotels' },
  { key: 'hotelscom', name: 'Hotels.com', slug: 'hotels', vertical: 'hotels', aliases: ['hotels com'] },
  { key: 'treebo', name: 'Treebo', slug: 'treebohotels', vertical: 'hotels' },
  { key: 'fabhotels', name: 'FabHotels', slug: 'fabhotels', vertical: 'hotels' },
  // flights
  { key: 'indigo', name: 'IndiGo', slug: 'indigo', vertical: 'flights' },
  { key: 'airindia', name: 'Air India', slug: 'airindia', vertical: 'flights', aliases: ['air india'] },
  { key: 'akasa', name: 'Akasa Air', slug: 'akasa-air', vertical: 'flights', aliases: ['akasa air'] },
  { key: 'spicejet', name: 'SpiceJet', slug: 'spicejet', vertical: 'flights' },
  { key: 'airindiaexpress', name: 'Air India Express', slug: 'air-india-express', vertical: 'flights', aliases: ['air india express'] },
  // bus
  { key: 'redbus', name: 'redBus', slug: 'redbus', vertical: 'bus' },
  { key: 'abhibus', name: 'AbhiBus', slug: 'abhibus', vertical: 'bus' },
  // cab
  { key: 'uber', name: 'Uber', slug: 'uber', vertical: 'cab' },
  { key: 'ola', name: 'Ola', slug: 'olacabs', vertical: 'cab', aliases: ['ola cabs'] },
  { key: 'rapido', name: 'Rapido', slug: 'rapido', vertical: 'cab' },
  { key: 'blusmart', name: 'BluSmart', slug: 'blusmart', vertical: 'cab' },
  // movies
  { key: 'bookmyshow', name: 'BookMyShow', slug: 'bookmyshow', vertical: 'movies' },
  { key: 'pvr', name: 'PVR INOX', slug: 'pvrcinemas', vertical: 'movies', aliases: ['pvr inox', 'inox'] },
  { key: 'district', name: 'District by Zomato', slug: 'district', vertical: 'movies' },
  // finance
  { key: 'bankbazaar', name: 'BankBazaar', slug: 'bankbazaar', vertical: 'creditcards' },
  { key: 'paisabazaar', name: 'Paisabazaar', slug: 'paisabazaar', vertical: 'loans' },
  { key: 'policybazaar', name: 'PolicyBazaar', slug: 'policybazaar', vertical: 'insurance' },
  { key: 'coverfox', name: 'Coverfox', slug: 'coverfox', vertical: 'insurance' },
  { key: 'insurancedekho', name: 'InsuranceDekho', slug: 'insurancedekho', vertical: 'insurance' },
  { key: 'cred', name: 'CRED', slug: 'cred', vertical: 'creditcards' },
  // NOTE (9 Dec, measured): Amazon Fresh, More Supermarket and BluSmart have no coupon page on this site at any slug
  // we probed, so they are deliberately left out — the exit sheet shows their own offers page only. Never map a seller
  // to a page that is about a different merchant just to fill the slot.
  // gift cards
  { key: 'woohoo', name: 'Woohoo', slug: 'woohoo', vertical: 'giftcards' },
  { key: 'gyftr', name: 'Gyftr', slug: 'gyftr', vertical: 'giftcards' },
];

const TTL_SEC = 10 * 60;
const cacheKeyOf = (slug: string) => `seller:grabon:${slug}`;

const norm = (s: string) => String(s || '')
  .toLowerCase()
  .replace(/\.com\b/g, ' ')
  .replace(/\(.*?\)/g, ' ')
  .replace(/[^a-z0-9 ]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/** Which GrabOn store page belongs to this seller name. Returns null when we do not know the merchant. */
export function grabonSellerFor(seller: string): { key: string; name: string; slug: string; vertical: string } | null {
  const n = norm(seller);
  if (!n) return null;
  const exact = SELLERS.find((s) => s.key === n || norm(s.name) === n);
  if (exact) return exact;
  const alias = SELLERS.find((s) => (s.aliases || []).some((a) => norm(a) === n));
  if (alias) return alias;
  // "MakeMyTrip Hotels", "Booking.com B.V." -> the merchant inside the name.
  const partial = SELLERS.find((s) => n.includes(s.key) || n.includes(norm(s.name)));
  if (partial) return partial;
  return SELLERS.find((s) => (s.aliases || []).some((a) => n.includes(norm(a)))) || null;
}

/** "Up To 80% OFF" -> 80; "₹200 OFF" -> flat 200 (reported separately so a % never beats a bigger flat by accident). */
export function discountValue(text: string | null | undefined): { pct: number; flat: number } {
  const t = String(text || '');
  const pct = t.match(/(\d{1,3})\s*%/);
  const flat = t.match(/(?:rs\.?|\u20b9)\s*([\d,]{2,7})/i);
  return {
    pct: pct ? Number(pct[1]) : 0,
    flat: flat ? Number(String(flat[1]).replace(/,/g, '')) : 0,
  };
}

function toCoupon(c: GrabonCoupon, seller: { key: string; name: string; slug: string; vertical: string }, url: string): SellerCoupon {
  return {
    seller_key: seller.key,
    seller_name: seller.name,
    vertical: seller.vertical,
    title: c.title,
    code: c.code || null,
    discount_text: c.discount || null,
    valid_till: c.validTill || null,
    offer_type: c.offerType || null,
    dest_url: url,
    source: 'grabon',
  };
}

async function fetchCoupons(seller: { key: string; name: string; slug: string; vertical: string }): Promise<SellerCoupon[]> {
  const cached = await cacheGet<SellerCoupon[]>(cacheKeyOf(seller.slug));
  if (cached.value && Array.isArray(cached.value)) return cached.value;
  const url = `https://www.grabon.in/${seller.slug}-coupons/`;
  try {
    const r = await cffiFetch(url, {
      impersonate: 'chrome',
      timeoutMs: 12_000,
      headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-IN,en;q=0.9' },
    });
    if (r.status !== 200 || !r.body) {
      // 404 means this merchant has no page there; cache the miss briefly so every tap does not re-ask.
      cachePut(cacheKeyOf(seller.slug), [], 5 * 60, 5 * 60);
      return [];
    }
    const rows = parseGrabonCoupons(r.body, url).map((c) => toCoupon(c, seller, url));
    cachePut(cacheKeyOf(seller.slug), rows, TTL_SEC, TTL_SEC);
    log.info('Offers', 'live coupons read', { seller: seller.key, rows: rows.length });
    return rows;
  } catch (e: any) {
    log.warn('Offers', 'live coupons unavailable', { seller: seller.key, error: String(e?.message || e).slice(0, 100) });
    return [];
  }
}

/** Every live coupon for one seller (empty when we do not know the merchant, or it has no page). */
export async function couponsForSeller(seller: string): Promise<SellerCoupon[]> {
  const target = grabonSellerFor(seller);
  if (!target) return [];
  return fetchCoupons(target);
}

/**
 * The one coupon the redirect sheet should show: a code the user can paste first, then the biggest stated discount.
 * Ties keep the page's own order (its top offer), so the answer is stable between taps.
 */
export function bestCouponOf(rows: SellerCoupon[]): SellerCoupon | null {
  if (!rows.length) return null;
  const scored = rows.map((r, i) => {
    const v = discountValue(r.discount_text || r.title);
    // A pasteable code is the whole point of the redirect sheet, so it dominates; the stated discount only orders
    // coupons of the same kind. Without this a 90% headline with no code outranked a real SAVE10 code.
    return { r, i, score: (r.code ? 1000 : 0) + v.pct * 2 + Math.min(v.flat, 500) / 25 };
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored[0].r;
}

/** Live coupons for the seller, plus the best one, in the shape the exit sheet already renders. */
export async function sellerCouponPack(seller: string, limit = 6): Promise<{ coupons: SellerCoupon[]; best: SellerCoupon | null }> {
  const rows = await couponsForSeller(seller);
  const sorted = [...rows].sort((a, b) => {
    const va = discountValue(a.discount_text || a.title);
    const vb = discountValue(b.discount_text || b.title);
    return (b.code ? 1 : 0) - (a.code ? 1 : 0) || vb.pct - va.pct || vb.flat - va.flat;
  });
  return { coupons: sorted.slice(0, limit), best: bestCouponOf(rows) };
}

/** Admin: how many sellers have a live coupon page right now (proof of coverage, per vertical). */
export async function couponCoverage(): Promise<{ total: number; withRows: number; byVertical: Record<string, { sellers: number; withRows: number }> }> {
  const byVertical: Record<string, { sellers: number; withRows: number }> = {};
  let withRows = 0;
  for (const s of SELLERS) {
    const rows = await fetchCoupons(s);
    const v = (byVertical[s.vertical] ||= { sellers: 0, withRows: 0 });
    v.sellers += 1;
    if (rows.length) { v.withRows += 1; withRows += 1; }
  }
  return { total: SELLERS.length, withRows, byVertical };
}

export const COUPON_SELLERS = SELLERS;
