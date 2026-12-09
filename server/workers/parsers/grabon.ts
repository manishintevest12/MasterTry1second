/**
 * GrabOn coupon parser.
 *
 * OWNER 9 Dec: the coupons vertical had no worker at all, so a coupon search answered empty with no failure to point
 * at. GrabOn publishes a per-store coupon page (grabon.in/<store>-coupons/) as plain server-rendered HTML with every
 * offer in a card that carries its own attributes — no key, no session, no browser.
 *
 * A coupon is a discount, not a priced product: the comparable fact is the offer text, the code and the validity, so
 * rows carry `discount_text`/`offer_type`/`valid_till` and no rupee price (the coupons vertical is exempt from the
 * price gate for exactly that reason). Nothing is invented: a card with no readable title is skipped.
 */
export interface GrabonCoupon {
  id: string;
  title: string;
  discount?: string;
  offerType?: string;
  code?: string;
  validTill?: string;
  url: string;
}

/**
 * A coupon code is what a user pastes at checkout: uppercase alphanumerics, no spaces. GrabOn's cards also carry
 * button captions in the same `data-code` attribute ("Deals Unlocked", "Enjoy the Deal!", "Price Reduced!"), and
 * showing one of those as the code would send the shopper to a checkout with a code that cannot work.
 */
const CODE_NOISE = /^(deal activated|activate offer|get deal|show coupon|view deal|grab deal)$/i;
const CODE_SHAPE = /^[A-Z0-9][A-Z0-9_-]{2,19}$/;

export function realCouponCode(raw: string): string | null {
  const code = String(raw || '').trim();
  if (!code || code.length > 20) return null;
  if (/\s/.test(code)) return null;              // "Deals Unlocked" is a caption, not a code
  if (!CODE_SHAPE.test(code)) return null;        // lowercase words, emoji, sentences
  if (CODE_NOISE.test(code)) return null;
  return code;
}

/** GrabOn advertises itself inside every store page; those rows are not the seller's offers. */
const SELF_PROMO = /grabon\s*(app|telegram|channel|whatsapp|newsletter)|join\s+(our|us on)\s+telegram|download\s+the\s+grabon/i;

export function isSellerOffer(title: string): boolean {
  return !SELF_PROMO.test(String(title || ''));
}

function text(html: string): string {
  return String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every coupon card on a GrabOn store page, newest first, deduped by offer text. */
export function parseGrabonCoupons(html: string, pageUrl: string): GrabonCoupon[] {
  const body = String(html || '');
  const out: GrabonCoupon[] = [];
  const seen = new Set<string>();
  const cardRe = /id="cpn_(\d+)"([\s\S]{0,6000}?)(?=id="cpn_\d+"|<\/section>|$)/g;
  let m: RegExpExecArray | null;
  while ((m = cardRe.exec(body))) {
    const id = m[1];
    const block = m[2];
    const titleRaw = block.match(/<p[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const title = text(titleRaw ? titleRaw[1] : '').slice(0, 200);
    if (!title) continue;
    if (!isSellerOffer(title)) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const offerType = (block.match(/data-gcpn-type="([^"]*)"/i) || [])[1] || '';
    const validTill = (block.match(/data-date="([^"]*)"/i) || [])[1] || '';
    const rawCode = (block.match(/data-code="([^"]*)"/i) || [])[1] || '';
    const code = realCouponCode(rawCode) || '';
    const discountRaw = block.match(/<span[^>]*class="[^"]*\bbm\b[^"]*"[^>]*>([\s\S]*?)<\/span>\s*<div/i);
    const discount = text(discountRaw ? discountRaw[1] : '').slice(0, 60);
    out.push({
      id,
      title,
      ...(discount ? { discount } : {}),
      ...(offerType ? { offerType } : {}),
      ...(code ? { code } : {}),
      ...(validTill ? { validTill } : {}),
      url: pageUrl,
    });
  }
  return out;
}

/** "amazon coupons" / "amazon promo code" -> "amazon". Returns null when no store can be named honestly. */
export function storeSlugFromQuery(query: string): string | null {
  const cleaned = String(query || '')
    .toLowerCase()
    .replace(/\b(coupons?|promo codes?|vouchers?|offers?|discount codes?|deals?|codes?|india|for|on|the|best|today)\b/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const slug = cleaned.split(' ')[0];
  return slug.length >= 3 ? slug : null;
}
