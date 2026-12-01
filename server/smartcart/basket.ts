/**
 * Smart Cart (owner rule): compare a BASKET of grocery products across
 * quick-commerce stores, total it per store, and redirect to the store with
 * the lowest FULL-basket cost. Pure functions — no I/O — so tests pin the
 * whole ranking; the API route feeds them real runSearch offers.
 */
export interface BasketItemIn { name: string; qty?: number }
export interface StoreOfferIn { seller: string; price: number; title: string; url: string | null }

export interface ItemCompare {
  name: string;              // what the user asked for
  qty: number;               // units wanted
  unitPrices: { seller: string; price: number; title: string; url: string | null }[]; // best price per store for THIS product
  found: boolean;
}

export interface StoreTotal {
  seller: string;
  total: number;             // sum of unit price x qty for the items the store carries
  itemsCovered: number;
  itemsMissing: number;      // basket items this store does NOT carry
  missing: string[];         // names of the missing items
  complete: boolean;         // carries the FULL basket
  itemized: { name: string; qty: number; price: number; unitPrice: number; url: string | null }[];
}

export interface MixLine {
  name: string; qty: number; seller: string; unitPrice: number; price: number; url: string | null;
}

/** OWNER 1 Dec ("pura total kr ke kaha sasta mil raha hai batana chahiye"): the cheapest way to buy the WHOLE
 *  basket, even when no single store carries every item. One line per item, each at the store that has it
 *  cheapest, with the full total and the stores involved. Pure arithmetic over the same prices the cards show. */
export interface BasketMix {
  total: number;
  lines: MixLine[];
  stores: string[];      // distinct stores in the mix, cheapest-first by spend
  covered: number;       // items with a price
  missing: string[];     // items nobody priced
}

export interface BasketComparison {
  items: ItemCompare[];
  stores: StoreTotal[];      // complete stores cheapest-first, then partial
  best?: StoreTotal;         // cheapest FULL basket (undefined when no store has all items)
  savingsVsWorst?: number;   // best complete vs most expensive complete store
  notFound: string[];        // basket items no store returned
  mix?: BasketMix;           // cheapest per-item split across stores (always present when anything is priced)
}

/** Unit price of a normalized offer (owner bug 22 Oct: `prices.price` does not
 *  exist on normalized offers — effectivePrice/mandatoryTotal do; reading `price`
 *  alone dropped EVERY grocery offer and broke the Smart Cart basket compare). */
export function unitPriceOf(o: { prices?: Record<string, unknown> } | null | undefined): number {
  const p = (o && o.prices) || {};
  return Number(
    (p as any).effectivePrice ?? (p as any).mandatoryTotal ?? (p as any).finalPayablePrice ?? (p as any).price ?? 0,
  ) || 0;
}

/** Normalize 'Amul Butter 100 g' == 'Amul Butter - 100g' for grouping. */
export function groceryProductKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    // packaging/qualifier parentheticals ('(old)', '(Pack of 2)') vary per store;
    // they are dropped so the same product+size groups together.
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    // glue a number to its unit so '100 g' == '100g'
    .replace(/(\d)\s*(g|gm|gram|grams|kg|ml|l|ltr|litre|liter|litre|pc|pcs|piece|pieces|pack|pk)\b/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Query tokens used to keep only offers that are actually the searched product. */
export function queryTokens(name: string): string[] {
  const stop = new Set(['the', 'a', 'an', 'of', 'for', 'best', 'cheap', 'price', 'buy', 'order', 'online']);
  return groceryProductKey(name).split(' ').filter((t) => t && !stop.has(t));
}

/**
 * From one product's raw offers, pick the product group (same normalized
 * title) that best matches the query — the group with the most matching
 * tokens, tie-broken by most sellers then cheapest price. Returns the best
 * per-store unit price for that product.
 */
export function bestUnitPricesPerStore(name: string, offers: StoreOfferIn[]):
  { unitPrices: ItemCompare['unitPrices']; foundTitle: string | null } {
  const want = queryTokens(name);
  const groups = new Map<string, StoreOfferIn[]>();
  for (const o of offers) {
    const key = groceryProductKey(o.title);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(o);
  }
  let bestKey: string | null = null;
  let bestScore = -1;
  const scored: { key: string; match: number; sellers: number; min: number }[] = [];
  for (const [key, rows] of groups) {
    const words = new Set(key.split(' '));
    const match = want.filter((t) => words.has(t)).length;
    if (match === 0 && want.length > 0) continue;   // not the searched product
    const sellers = new Set(rows.map((r) => r.seller)).size;
    const min = Math.min(...rows.filter((r) => r.price > 0).map((r) => r.price), Infinity);
    scored.push({ key, match, sellers, min });
  }
  if (scored.length) {
    scored.sort((a, b) => (b.match - a.match) || (b.sellers - a.sellers) || ((a.min === Infinity ? 1e12 : a.min) - (b.min === Infinity ? 1e12 : b.min)));
    bestKey = scored[0].key;
    bestScore = scored[0].match;
  }
  if (!bestKey) return { unitPrices: [], foundTitle: null };
  // Per store: cheapest offer of that product on that store.
  const perStore = new Map<string, { price: number; title: string; url: string | null }>();
  for (const o of groups.get(bestKey)!) {
    if (!(o.price > 0)) continue;                     // honest: no price, no entry
    const cur = perStore.get(o.seller);
    if (!cur || o.price < cur.price) perStore.set(o.seller, { price: o.price, title: o.title, url: o.url });
  }
  const unitPrices = Array.from(perStore.entries())
    .map(([seller, v]) => ({ seller, price: v.price, title: v.title, url: v.url }))
    .sort((a, b) => a.price - b.price);
  // OWNER 1 Dec: a 'Farm Eggs 6' basket line was priced at Rs.1,399 (a 6x6 tray) while every other store had the
  // 6-pack for tens of rupees, and that one row decided the total. Inside ONE product group a price more than 3x
  // the cheapest is a different pack/size, not a real price for this item, so it is dropped. The cheapest row is
  // always kept, and a genuine spread (Rs.30 / 35 / 40) is untouched.
  const floor = unitPrices[0]?.price || 0;
  const sane = floor > 0 ? unitPrices.filter((u) => u.price <= floor * 3) : unitPrices;
  return { unitPrices: sane, foundTitle: bestKey ? (groups.get(bestKey)![0]?.title || null) : null };
}

/**
 * Rank every store by FULL-basket total. Complete stores (carry every item)
 * come first, cheapest-first; partial stores follow honestly with their
 * missing list. best = cheapest complete store; savings vs the dearest
 * complete store. Pure + deterministic.
 */
export function computeStoreTotals(items: ItemCompare[]): BasketComparison {
  const notFound = items.filter((i) => !i.found).map((i) => i.name);
  const storeNames = new Set<string>();
  for (const it of items) for (const u of it.unitPrices) storeNames.add(u.seller);

  const stores: StoreTotal[] = [];
  for (const seller of storeNames) {
    let total = 0; let itemsCovered = 0;
    const missing: string[] = [];
    const itemized: StoreTotal['itemized'] = [];
    for (const it of items) {
      const q = it.qty > 0 ? it.qty : 1;
      const match = it.unitPrices.find((u) => u.seller === seller);
      if (match) {
        total += match.price * q;
        itemsCovered += 1;
        itemized.push({ name: it.name, qty: q, price: match.price * q, unitPrice: match.price, url: match.url });
      } else {
        missing.push(it.name);
      }
    }
    stores.push({ seller, total, itemsCovered, itemsMissing: missing.length, missing, complete: missing.length === 0, itemized });
  }

  const complete = stores.filter((s) => s.complete).sort((a, b) => a.total - b.total);
  const partial = stores.filter((s) => !s.complete).sort((a, b) => b.itemsCovered - a.itemsCovered || a.total - b.total);
  const best = complete[0];
  const worst = complete.length > 1 ? complete[complete.length - 1] : undefined;

  // Cheapest way to buy the whole basket, item by item (unitPrices is already cheapest-first).
  const lines: MixLine[] = [];
  const missing: string[] = [];
  for (const it of items) {
    const q = it.qty > 0 ? it.qty : 1;
    const cheapest = it.unitPrices[0];
    if (!cheapest) { missing.push(it.name); continue; }
    lines.push({ name: it.name, qty: q, seller: cheapest.seller, unitPrice: cheapest.price, price: cheapest.price * q, url: cheapest.url });
  }
  const spend = new Map<string, number>();
  for (const l of lines) spend.set(l.seller, (spend.get(l.seller) || 0) + l.price);
  const mix: BasketMix = {
    total: Math.round(lines.reduce((a, l) => a + l.price, 0) * 100) / 100,
    lines,
    stores: Array.from(spend.entries()).sort((a, b) => b[1] - a[1]).map(([seller]) => seller),
    covered: lines.length,
    missing,
  };

  return {
    items,
    stores: [...complete, ...partial],
    best,
    savingsVsWorst: best && worst ? Math.max(0, Math.round((worst.total - best.total) * 100) / 100) : undefined,
    notFound,
    mix,
  };
}

/**
 * OWNER 24 Nov ("smart cart 10-min grocery mai smart comparison kre mtlb agar maine aloo pyaaz add kiya tho wo
 * bataye cart mai ki sbse sasta blinkit mai hai yaa zepto mai aise"): the store cards already rank the basket, but
 * the shopper had to read four cards and work out the answer. This turns the ranking into ONE sentence both clients
 * print verbatim, so the website and the app can never phrase the same basket differently.
 *
 * Pure + deterministic: every number comes from the comparison, nothing is estimated.
 */
export interface BasketVerdict {
  kind: 'complete' | 'mix' | 'partial' | 'empty';
  /** The store to shop at when ONE store is cheapest, or the biggest-spend store of the winning split. */
  store: string | null;
  /** The cheapest FULL total for the basket as added (split or one-stop). */
  total: number | null;
  /** Runner-up ONE-STOP complete store, when one exists. */
  nextStore: string | null;
  nextTotal: number | null;
  /** Rupees the winner saves on the SAME basket versus the runner-up. */
  savesVsNext: number | null;
  headline: string;
  detail: string;
}

const rupees = (n: number) => `\u20B9${Math.round(n).toLocaleString('en-IN')}`;
const storeList = (names: string[]) => names.length <= 1 ? (names[0] || '') : `${names.slice(0, -1).join(', ')} + ${names[names.length - 1]}`;

export function basketVerdict(c: BasketComparison): BasketVerdict {
  const complete = c.stores.filter((s) => s.complete);          // already cheapest-first
  const best = complete[0];
  const items = c.items.length;
  const mix = c.mix;

  if (!mix || mix.covered === 0) {
    return {
      kind: 'empty', store: null, total: null, nextStore: null, nextTotal: null, savesVsNext: null,
      headline: 'No store returned a price for this basket right now.',
      detail: 'Try a shorter product name (\u201catta\u201d instead of \u201cAashirvaad atta 5 kg\u201d) and compare again.',
    };
  }

  const mixTotal = mix.total;
  const whole = mix.covered === items;
  const splitSaves = best ? Math.round((best.total - mixTotal) * 100) / 100 : 0;
  // The split wins only when it is meaningfully cheaper than the cheapest one-stop shop.
  const splitWins = whole && (!best || splitSaves > 0.5);

  if (whole && splitWins) {
    const single = mix.stores.length === 1 ? mix.stores[0] : null;
    const perStore = new Map<string, number>();
    for (const l of mix.lines) perStore.set(l.seller, (perStore.get(l.seller) || 0) + l.price);
    const breakdown = Array.from(perStore.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([seller, amt]) => `${seller} ${rupees(amt)}`)
      .join(' + ');
    return {
      kind: 'mix',
      store: single || (best ? null : mix.stores[0] || null),
      total: mixTotal,
      nextStore: best ? best.seller : null,
      nextTotal: best ? best.total : null,
      savesVsNext: best && splitSaves > 0 ? splitSaves : null,
      headline: single
        ? `Cheapest total: ${rupees(mixTotal)} at ${single}`
        : `Cheapest total: ${rupees(mixTotal)} for all ${items} item${items > 1 ? 's' : ''}`,
      detail: single
        ? `Every item is cheapest at ${single} right now.`
        : `${breakdown}.${best ? ` All at ${best.seller} would be ${rupees(best.total)}${splitSaves > 0 ? ` \u2014 ${rupees(splitSaves)} more` : ''}.` : ''}`,
    };
  }

  if (best) {
    const next = complete[1] || null;
    const saves = next ? Math.round((next.total - best.total) * 100) / 100 : null;
    return {
      kind: 'complete',
      store: best.seller,
      total: best.total,
      nextStore: next ? next.seller : null,
      nextTotal: next ? next.total : null,
      savesVsNext: saves != null && saves > 0 ? saves : null,
      headline: `Cheapest full basket: ${best.seller} \u2014 ${rupees(best.total)}`,
      detail: next
        ? saves != null && saves > 0
          ? `${rupees(saves)} less than ${next.seller} for the same ${items} item${items > 1 ? 's' : ''}.`
          : `${next.seller} costs the same for this basket.`
        : `The only store carrying all ${items} item${items > 1 ? 's' : ''} right now.`,
    };
  }

  // Nobody carries everything: still answer with the cheapest way to get the whole basket.
  const missing = mix.missing.slice(0, 3).join(', ') + (mix.missing.length > 3 ? '\u2026' : '');
  const perStore = new Map<string, number>();
  for (const l of mix.lines) perStore.set(l.seller, (perStore.get(l.seller) || 0) + l.price);
  const breakdown = Array.from(perStore.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([seller, amt]) => `${seller} ${rupees(amt)}`)
    .join(' + ');
  return {
    kind: 'partial',
    store: mix.stores[0] || null,
    total: mixTotal,
    nextStore: null,
    nextTotal: null,
    savesVsNext: null,
    headline: `Cheapest total so far: ${rupees(mixTotal)} for ${mix.covered}/${items} item${items > 1 ? 's' : ''}`,
    detail: `${breakdown}. No store priced: ${missing}.`,
  };
}
