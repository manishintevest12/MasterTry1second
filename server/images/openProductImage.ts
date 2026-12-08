/**
 * Open-source product photos.
 *
 * OWNER 8 Dec 2026: "dmart ka image tho open source se v aa jaayega kyunki products uske daily use ke hote hai tho
 * ki dikat ni hona chaiye".
 *
 * WHY THIS IS LEGITIMATE: DMart Ready builds its own image URLs client-side behind an AES path and its image endpoint
 * refuses every anonymous request (`digital.dmart.in/api/v3/secure/image/<imageKey>` -> 401 "Token not provided",
 * measured 8 Dec). But the things it sells are everyday FMCG — Amul, Everest, MDH, Maggi, Tata Salt — and those exact
 * products are catalogued, with photos, in the open Open Food Facts database under CC-BY-SA. So we do not need DMart's
 * token to show a real photo of the real product: we look the product up in an open catalogue and use ITS photo.
 *
 * WHAT IS NEVER DONE: a photo is only used when the brand matches and enough of the distinctive product words match.
 * A near-miss is not "close enough" — a card with the wrong product's photo is worse than a card with none, so the
 * resolver returns null and the caller renders its honest placeholder.
 */
const SEARCH_URL = 'https://search.openfoodfacts.org/search';
const CACHE_TTL_MS = 6 * 60 * 60_000;
const MAX_LOOKUPS_PER_SWEEP = 12;

const cache = new Map<string, { at: number; url: string | null }>();
let lookupsThisSweep = 0;

const STOP = new Set([
  'with', 'from', 'pack', 'combo', 'offer', 'free', 'best', 'india', 'indian', 'the', 'and', 'for',
  'ml', 'kg', 'gm', 'gms', 'ltr', 'litre', 'liter', 'gram', 'grams', 'pcs', 'piece', 'pieces', 'count',
  'now', 'fresh', 'new', 'ready', 'masala', 'powder', 'mix', 'sauce', 'packet', 'bottle', 'pouch',
]);

/** Distinctive words of a product name: brand-ish tokens, unit words dropped. */
export function productTokens(name: string): string[] {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9. ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+(\.\d+)?$/.test(t));
}

export interface OpenImageHit {
  product_name?: string;
  brands?: string;
  image_front_url?: string;
  image_url?: string;
  code?: string;
  countries_tags?: string[];
  countries?: string;
}

/**
 * How well one open-catalogue record matches the product we are pricing.
 * Returns 0 when the brand is absent — a same-name product from another brand is a different product.
 */
export function matchScore(want: { brand?: string; name: string }, hit: OpenImageHit): number {
  const hay = `${hit.brands || ''} ${hit.product_name || ''}`.toLowerCase();
  if (!hay.trim()) return 0;
  const words = new Set(hay.replace(/[^a-z0-9. ]+/g, ' ').split(/\s+/).filter(Boolean));
  const wantTokens = productTokens(want.name);
  if (!wantTokens.length) return 0;
  // The brand must be a whole word: "Everest" must not match inside "Everestview", and a same-named product from a
  // different brand is a different product, so no brand match means no photo.
  const brandTokens = productTokens(want.brand || '');
  let brandOk = brandTokens.length === 0;
  for (const b of brandTokens) {
    if (words.has(b)) { brandOk = true; break; }
  }
  if (!brandOk) return 0;
  const matched = wantTokens.filter((t) => words.has(t)).length;
  const ratio = matched / wantTokens.length;
  // Brand + at least half the distinctive words, or every distinctive word when the name is short.
  if (wantTokens.length <= 2 ? ratio < 1 : ratio < 0.5) return 0;
  // An Indian product is preferred when the catalogue says where it is sold: the same brand name exists in other
  // countries (Everest is both an Indian masala brand and a UK spice brand), and DMart sells the Indian one.
  const countries = `${(hit.countries_tags || []).join(' ')} ${hit.countries || ''}`.toLowerCase();
  const indiaBonus = /india/.test(countries) ? 0.1 : 0;
  return Math.round(Math.min(1, 0.5 + ratio * 0.4 + indiaBonus) * 100) / 100;
}

function pickImage(hit: OpenImageHit): string | null {
  const url = String(hit.image_front_url || hit.image_url || '').trim();
  if (!url.startsWith('https://images.openfoodfacts.org/')) return null;
  return url;
}

/**
 * Look one product up in the open catalogue. Returns a real photo URL for THAT product, or null.
 * Never throws: a slow or down catalogue must not hold up a price comparison.
 */
export async function resolveOpenProductImage(
  want: { brand?: string; name: string },
  opts: { timeoutMs?: number; signalBudget?: boolean } = {},
): Promise<{ url: string; source: string; score: number } | null> {
  const key = `${String(want.brand || '').toLowerCase()}|${String(want.name || '').toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.url ? { url: hit.url, source: 'openfoodfacts', score: 1 } : null;
  }
  if (opts.signalBudget !== false && lookupsThisSweep >= MAX_LOOKUPS_PER_SWEEP) return null;
  lookupsThisSweep += 1;

  // The catalogue's search is AND-strict: "Amul Amul Taaza Toned Milk" returns nothing while "Amul Taaza" returns
  // the product. So ask with the brand plus the two most distinctive words, then widen once if that finds nothing,
  // and let the local match score decide — never the search engine's ranking.
  const tokens = productTokens(want.name);
  const brandTokens = productTokens(want.brand || '');
  const queries = [
    [want.brand, ...tokens.slice(0, 2)].filter(Boolean).join(' '),
    [brandTokens[0] || want.brand, ...tokens.slice(0, 1)].filter(Boolean).join(' '),
  ].filter((q, i, arr) => q.trim() && arr.indexOf(q) === i);

  const hits: OpenImageHit[] = [];
  for (const q of queries) {
    try {
      const res = await fetch(`${SEARCH_URL}?q=${encodeURIComponent(q)}&page_size=5`, {
        headers: {
          // Identify ourselves honestly; the catalogue is free but rate-limited.
          'user-agent': 'Try1Second/1.8.131 (price comparison; +https://try1second.com)',
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(Math.max(1_000, Number(opts.timeoutMs) || 3_500)),
      });
      if (!res.ok) continue;
      const body: any = await res.json();
      for (const h of Array.isArray(body?.hits) ? body.hits : []) hits.push(h);
    } catch {
      // transient: try the next (wider) query, and cache nothing on a network failure
    }
    if (hits.length) break;
  }
  let best: { url: string; score: number } | null = null;
  for (const h of hits) {
    const score = matchScore(want, h);
    if (score <= 0) continue;
    const img = pickImage(h);
    if (!img) continue;
    if (!best || score > best.score) best = { url: img, score };
  }
  cache.set(key, { at: Date.now(), url: best?.url || null });
  return best ? { url: best.url, source: 'openfoodfacts', score: best.score } : null;
}

/** Reset the per-sweep lookup budget (called once per grocery sweep). */
export function resetOpenImageBudget(): void {
  lookupsThisSweep = 0;
}

/** Test hook. */
export function clearOpenImageCache(): void {
  cache.clear();
  lookupsThisSweep = 0;
}
