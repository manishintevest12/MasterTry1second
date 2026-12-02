/**
 * HOTEL ROW NORMALISATION (owner 2 Dec 2026: "same hotel ka price yatra pr bahut jyda aa raha hai ... oyo sirf ek din
 * ka kr raha hai ... fix kro").
 *
 * Measured on the live answer for "Super Collection O Indore Near Omax City 1" (Indore):
 *   OYO   Rs.783  -> "per night on OYO (Rs.783 + Rs.84 tax; total Rs.867)"      <- tax-EXCLUSIVE headline
 *   Yatra Rs.2069 -> "per night on Yatra (Rs.1862 base + taxes; total Rs.2069)"  <- INCLUSIVE headline, PREMIUM room
 *   Yatra Rs.1218 -> "per night on Yatra (Rs.1095 base + taxes; total Rs.1218)"  <- the same hotel's cheaper room
 * So the card compared OYO's tax-exclusive price for its cheapest room against Yatra's all-in price for its dearest
 * room and claimed "62% less than other sites". Two separate faults, both fixed here:
 *
 *  1. A seller was published several times for one hotel (Yatra twice, Agoda twice, OYO twice) because each row is a
 *     ROOM TYPE. A metasearch card compares a property's CHEAPEST bookable rate per seller, so only the cheapest row
 *     per (hotel, seller) survives - the premium-room duplicate no longer sets the "other sites" price.
 *  2. Sellers quoted different bases: OYO's headline excludes tax, Yatra's and Agoda's include it. Comparing them
 *     inflates the saving. Every hotel row is now ranked on the INCLUSIVE total (what the guest actually pays), with
 *     the seller's own tax-exclusive number preserved in attributes.price_basis / prices.basePrice.
 *
 * Nothing is invented: the inclusive number is the one the seller itself published, and a row that publishes no tax
 * breakdown keeps its own price untouched.
 */
import { normalizeHotelName } from '../common/hotelNormalize';

export interface HotelNormalizeStats {
  deduped: number;
  inclusiveAdjusted: number;
  groups: number;
}

function inclusiveOf(o: any): number {
  const a = (o && o.attributes) || {};
  const direct = Number(a.price_inclusive ?? a.priceInclusive ?? 0) || 0;
  if (direct > 0) return direct;
  // Fallback: our own parsers write the inclusive total into price_basis text
  // ("per night on OYO (Rs.783 + Rs.84 tax; total Rs.867)"). Parsing our own generated string is safe.
  const m = /(?:total|inclusive)\s*\u20B9?\s*([\d,]+)/i.exec(String(a.price_basis || ''));
  if (m) {
    const n = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

/**
 * Keep one row per (hotel, seller) - the cheapest - and rank on the inclusive total.
 * Pure: returns a new array, never mutates the caller's rows.
 */
export function normalizeHotelRows<T extends Record<string, any>>(
  rows: T[],
  city: string,
): { rows: T[]; stats: HotelNormalizeStats } {
  const stats: HotelNormalizeStats = { deduped: 0, inclusiveAdjusted: 0, groups: 0 };
  const list = Array.isArray(rows) ? rows : [];
  const priceOf = (o: any) => Number(o?.prices?.effectivePrice ?? o?.prices?.mandatoryTotal ?? o?.price ?? 0) || 0;

  const groups = new Map<string, T[]>();
  for (const r of list) {
    const seller = String((r as any)?.seller || (r as any)?.vendor || '').toLowerCase().trim();
    const key = `${normalizeHotelName(String((r as any)?.title || ''), city)}|${seller}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  stats.groups = groups.size;

  const kept: T[] = [];
  for (const [, members] of groups) {
    if (members.length > 1) {
      members.sort((a, b) => (priceOf(a) || Infinity) - (priceOf(b) || Infinity));
      stats.deduped += members.length - 1;
    }
    const row = members[0] as any;
    const inclusive = inclusiveOf(row);
    const shown = priceOf(row);
    // Only adjust when the seller published a bigger inclusive total than the headline it was ranked on.
    if (inclusive > 0 && inclusive > shown + 0.5) {
      const prices = { ...(row.prices || {}) };
      const base = Number(prices.basePrice ?? prices.price ?? row.price ?? shown) || shown;
      prices.basePrice = base;               // what the seller's own card shows (tax-exclusive)
      prices.mandatoryTotal = inclusive;     // what the guest actually pays
      prices.effectivePrice = inclusive;     // the number this row is ranked on
      kept.push({ ...row, prices, attributes: { ...(row.attributes || {}), price_basis_ranked: 'inclusive' } });
      stats.inclusiveAdjusted += 1;
    } else {
      const exclusive = Number(row?.attributes?.price_exclusive ?? 0) || 0;
      if (exclusive > 0 && exclusive < shown) {
        kept.push({ ...row, prices: { ...(row.prices || {}), basePrice: exclusive } });
      } else {
        kept.push(row);
      }
    }
  }
  return { rows: kept, stats };
}
