/**
 * Coupons worker (India). A coupon search runs ONLY this worker.
 *
 * OWNER 9 Dec: "results accurate and fast hone chaiye bina kissi rukawat se ... all 13 verticals on every sites" — and
 * the 8 Dec sweep showed the coupons vertical answering with zero rows and not even a failure, because no worker had
 * ever been registered for it. The affiliate feeds (Cuelinks/VCommission) that were meant to fill it are credential
 * gated, so the vertical was empty by construction.
 *
 * Source (browserless, curl_cffi chrome, no key, verified live 9 Dec 2026):
 *  - GrabOn: grabon.in/<store>-coupons/ is server-rendered HTML where every offer is a card carrying its own
 *    attributes (offer type, validity, code). 68 live Amazon offers parsed on 9 Dec.
 *
 * Honesty rules:
 *  - The store must be named in the query. Without one there is no page to read, so the task says so instead of
 *    guessing a store.
 *  - A store page that 404s/410s is reported as EMPTY_RESPONSE ("no coupon page for this store"), never as "no offers".
 *  - A coupon carries no rupee price; it carries its offer text, code and validity. The coupons vertical is exempt
 *    from the price gate for exactly that reason.
 */
import { registerVerticalWorker, looksLikeChallenge, type VerticalWorker, type WorkerTaskContext } from '../verticalWorker';
import { AcquisitionError } from '../../common/httpClient';
import { newRawItem } from '../../sources/contract';
import { parseGrabonCoupons, storeSlugFromQuery } from '../parsers/grabon';

function q(ctx: WorkerTaskContext): string {
  return String(ctx.query?.rawQuery || '').trim();
}

const STORE_LABELS: Record<string, string> = {
  amazon: 'Amazon', flipkart: 'Flipkart', myntra: 'Myntra', ajio: 'AJIO', swiggy: 'Swiggy',
  zomato: 'Zomato', bigbasket: 'BigBasket', nykaa: 'Nykaa', tatacliq: 'Tata CLiQ', croma: 'Croma',
  makemytrip: 'MakeMyTrip', goibibo: 'Goibibo', ixigo: 'ixigo', agoda: 'Agoda', booking: 'Booking.com',
  dominos: 'Domino\'s', pizzahut: 'Pizza Hut', kfc: 'KFC', uber: 'Uber', ola: 'Ola', paytm: 'Paytm',
  phonepe: 'PhonePe', zepto: 'Zepto', blinkit: 'Blinkit', jiomart: 'JioMart', dmart: 'DMart',
};

const couponsWorker: VerticalWorker = {
  vertical: 'coupons',
  tasks: [
    {
      sourceId: 'w_coupons_grabon',
      name: 'Coupons worker: GrabOn store pages',
      priority: 12,
      timeoutMs: 20_000,
      run: async (ctx) => {
        const query = q(ctx);
        if (!query) return [];
        const slug = storeSlugFromQuery(query);
        if (!slug) {
          throw new AcquisitionError('EMPTY_RESPONSE', `Coupons need a store name (e.g. "amazon coupons"); "${query}" names none.`);
        }
        const url = `https://www.grabon.in/${slug}-coupons/`;
        const r = await ctx.fetch(url, { headers: { 'Accept-Language': 'en-IN,en;q=0.9' } });
        if (r.status === 404 || r.status === 410) {
          throw new AcquisitionError('EMPTY_RESPONSE', `GrabOn has no coupon page for "${slug}" (HTTP ${r.status}).`);
        }
        if (r.status !== 200 || !r.body) {
          throw new AcquisitionError('ACCESS_CHALLENGE', `GrabOn HTTP ${r.status} for ${url}`, r.status);
        }
        if (looksLikeChallenge(r.body)) throw new AcquisitionError('ACCESS_CHALLENGE', 'GrabOn presented a challenge page');
        const offers = parseGrabonCoupons(r.body, url);
        if (!offers.length) {
          throw new AcquisitionError('EMPTY_RESPONSE', `GrabOn page for "${slug}" carried no readable offers.`);
        }
        const seller = STORE_LABELS[slug] || slug.charAt(0).toUpperCase() + slug.slice(1);
        return offers.slice(0, 20).map((o) => newRawItem(ctx.source, {
          title: o.title,
          seller,
          sellerUrl: url,
          currency: 'INR',
          brand: seller,
          attributes: {
            store: seller,
            ...(o.discount ? { discount_text: o.discount } : {}),
            ...(o.offerType ? { offer_type: o.offerType } : {}),
            ...(o.validTill ? { valid_till: o.validTill } : {}),
            ...(o.code ? { coupon_code: o.code } : {}),
            offer_page: url,
            price_basis: 'a coupon is a discount, not a priced product: the offer text, code and validity are the comparable facts',
            data_note: `Offer as published by GrabOn for ${seller}, observed ${new Date().toISOString().slice(0, 10)}; the store decides the final discount at checkout`,
          },
          evidence: {
            sourceUrl: url,
            sourceReference: `grabon:${slug}:${o.id}`,
            extractedFields: ['title', ...(o.discount ? ['discount_text'] : []), ...(o.code ? ['coupon_code'] : []), ...(o.validTill ? ['valid_till'] : [])],
          },
        }));
      },
    },
  ],
};

registerVerticalWorker(couponsWorker);
