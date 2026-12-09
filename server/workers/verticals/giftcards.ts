/**
 * Gift cards worker (India). A gift-card search runs ONLY this worker.
 *
 * OWNER 9 Dec: the giftcards vertical answered with zero rows and no failure — no worker was ever registered for it,
 * and the affiliate feeds that were supposed to fill it need credentials we do not have.
 *
 * Source (browserless, curl_cffi chrome, no key, verified live 9 Dec 2026):
 *  - Flipkart: the ordinary search page is server-rendered and the e-commerce parser already reads it. A gift-card
 *    query returns real gift-card SKUs with real denominations (verified: ₹25 to ₹10000, digital and physical).
 *
 * Honesty rules:
 *  - Only rows that ARE gift cards are kept (a "gift card" search also returns unrelated merchandise).
 *  - When the query names a brand ("amazon gift card"), rows from other brands are dropped: an Estele card is not an
 *    Amazon card, and showing it as one would be a wrong answer, not a thin one.
 *  - No rows after those filters is an honest EMPTY_RESPONSE naming the brand, never a padded list.
 */
import { registerVerticalWorker, looksLikeChallenge, type VerticalWorker, type WorkerTaskContext } from '../verticalWorker';
import { AcquisitionError } from '../../common/httpClient';
import { parseFlipkart } from '../parsers/flipkart';
import { parseAmazonIn } from '../parsers/amazonIn';

function q(ctx: WorkerTaskContext): string {
  return String(ctx.query?.rawQuery || '').trim();
}

/** Brands whose name can appear in a gift-card query. Used only to decide which rows are the RIGHT brand. */
const BRANDS = [
  'amazon', 'flipkart', 'myntra', 'ajio', 'nykaa', 'swiggy', 'zomato', 'bigbasket', 'dmart', 'jiomart',
  'taj', 'marriott', 'itc', 'radisson', 'oyo', 'makemytrip', 'goibibo', 'cleartrip', 'yatra', 'ixigo',
  'bookmyshow', 'pvr', 'inox', 'croma', 'reliance', 'tata', 'westside', 'lifestyle', 'shoppers stop',
  'starbucks', 'dominos', 'pizzahut', 'kfc', 'burger king', 'google play', 'apple', 'netflix', 'spotify',
  'uber', 'ola', 'paytm', 'phonepe', 'freecharge', 'mobikwik',
];

function brandFromQuery(query: string): string | null {
  const t = String(query || '').toLowerCase();
  return BRANDS.find((b) => t.includes(b)) || null;
}

/** Shared row shaping: a gift card is a priced SKU, so the denomination is the comparable fact. */
function shape(rows: any[], source: any, brand: string | null, url: string): any[] {
  return rows.slice(0, 20).map((it: any) => ({
    ...it,
    brand: it.brand || (brand ? brand.replace(/\b\w/g, (c) => c.toUpperCase()) : 'Gift card'),
    attributes: {
      ...(it.attributes || {}),
      product_type: 'gift_card',
      denomination: it.price ? `₹${it.price}` : '',
      gift_card_page: url,
      data_note: `Gift-card SKU as listed by the seller, observed ${new Date().toISOString().slice(0, 10)}; the issuer's terms decide where it can be redeemed`,
    },
  }));
}

const giftCardsWorker: VerticalWorker = {
  vertical: 'giftcards',
  tasks: [
    {
      sourceId: 'w_giftcards_flipkart',
      name: 'Gift cards worker: Flipkart gift-card search',
      priority: 12,
      timeoutMs: 25_000,
      run: async (ctx) => {
        const query = q(ctx);
        if (!query) return [];
        const term = /gift\s*card/i.test(query) ? query : `${query} gift card`;
        const url = `https://www.flipkart.com/search?q=${encodeURIComponent(term)}`;
        const r = await ctx.fetch(url, { headers: { 'Accept-Language': 'en-IN,en;q=0.9' } });
        if (r.status !== 200 || !r.body) {
          throw new AcquisitionError('ACCESS_CHALLENGE', `Flipkart gift-card search HTTP ${r.status}`, r.status);
        }
        if (looksLikeChallenge(r.body)) throw new AcquisitionError('ACCESS_CHALLENGE', 'Flipkart presented a challenge page');
        const parsed = parseFlipkart(r.body, ctx.source, url);
        const cards = parsed.filter((it: any) => /gift\s*card/i.test(String(it.title || '')));
        const brand = brandFromQuery(query);
        const wanted = brand ? cards.filter((it: any) => new RegExp(brand.replace(/\s+/g, '\\s*'), 'i').test(String(it.title || ''))) : cards;
        if (!wanted.length) {
          throw new AcquisitionError(
            'EMPTY_RESPONSE',
            brand
              ? `Flipkart has no ${brand} gift card on its search page right now (${cards.length} other gift cards found, none ${brand}).`
              : 'Flipkart gift-card search returned no gift-card rows.',
          );
        }
        return shape(wanted, ctx.source, brand, url);
      },
    },
    {
      // Amazon.in: verified 9 Dec 2026 — a plain request gets a 1.3 KB stub, but with a full browser header set the
      // search page is 872 KB of real Amazon Pay gift cards. This is what makes "amazon gift card" answer with
      // AMAZON cards instead of being refused for brand accuracy.
      sourceId: 'w_giftcards_amazon',
      name: 'Gift cards worker: Amazon.in gift-card search',
      priority: 12,
      timeoutMs: 25_000,
      run: async (ctx) => {
        const query = q(ctx);
        if (!query) return [];
        const term = /gift\s*card/i.test(query) ? query : `${query} gift card`;
        const url = `https://www.amazon.in/s?k=${encodeURIComponent(term)}`;
        const r = await ctx.fetch(url, {
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-IN,en-GB;q=0.9,en;q=0.8',
            'Upgrade-Insecure-Requests': '1',
          },
        });
        if (r.status !== 200 || !r.body) throw new AcquisitionError('ACCESS_CHALLENGE', `Amazon gift-card search HTTP ${r.status}`, r.status);
        if (looksLikeChallenge(r.body)) throw new AcquisitionError('ACCESS_CHALLENGE', 'Amazon presented a challenge page');
        const parsed = parseAmazonIn(r.body, ctx.source, url);
        const cards = parsed.filter((it: any) => /gift\s*card/i.test(String(it.title || '')));
        const brand = brandFromQuery(query);
        const wanted = brand ? cards.filter((it: any) => new RegExp(brand.replace(/\s+/g, '\\s*'), 'i').test(String(it.title || ''))) : cards;
        if (!wanted.length) {
          throw new AcquisitionError('EMPTY_RESPONSE', brand ? `Amazon has no ${brand} gift card on this search page right now.` : 'Amazon gift-card search returned no gift-card rows.');
        }
        return shape(wanted, ctx.source, brand, url);
      },
    },
  ],
};

registerVerticalWorker(giftCardsWorker);
