/**
 * DMart Ready (dmart.in) search parser.
 *
 * OWNER 8 Dec ("okay add dmart and bigbasket as well"): DMart had NO source in the
 * registry at all, so no budget or relevance fix could ever surface it.
 *
 * Flow (verified live from the sandbox, 8 Dec 2026):
 *   GET https://digital.dmart.in/api/v3/secure/search/<term>?page=1&size=20&channel=web
 *   -> { totalRecords, products: [ { name, manufacturer, targetUrl, sKUs: [...] } ] }
 *
 * Each product carries its packs as sKUs:
 *   name ("Amul Taaza Toned Milk : 1 L"), priceMRP ("80.00"), priceSALE ("77.00"),
 *   variantTextValue ("1 L"), skuUniqueID, articleNumber, availabilityType ("A" = available),
 *   invStatus ("2"), imageKey / productImageKey.
 *
 * The site's own image URLs are built client-side behind an AES-encrypted path, so no
 * product photo is claimed here: a card without a picture is honest, a guessed URL is not.
 * The PDP link is real (targetUrl is "/pdp/<id>").
 */
import type { RawSourceItem, SourceConfig } from '../../types';
import { newRawItem } from '../../sources/contract';

export interface DmartSku {
  name?: string;
  priceMRP?: string;
  priceSALE?: string;
  variantTextValue?: string;
  skuUniqueID?: string | number;
  articleNumber?: string | number;
  availabilityType?: string;
  invStatus?: string;
  buyable?: boolean;
}

export interface DmartProduct {
  name?: string;
  manufacturer?: string;
  targetUrl?: string;
  sKUs?: DmartSku[];
}

const num = (v: unknown): number | null => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** "Amul Taaza Toned Milk : 1 L" -> base "Amul Taaza Toned Milk", pack "1 L". */
function splitSkuName(skuName: string, productName: string): { base: string; pack: string } {
  const s = String(skuName || '').trim();
  const p = String(productName || '').trim();
  if (p && s.toLowerCase().startsWith(p.toLowerCase())) {
    const rest = s.slice(p.length).replace(/^[\s:|-]+/, '').trim();
    return { base: p, pack: rest };
  }
  const parts = s.split(/\s*:\s*/);
  if (parts.length === 2) return { base: parts[0].trim(), pack: parts[1].trim() };
  return { base: s || p, pack: '' };
}

export function parseDmart(rawBody: string, source: SourceConfig, pageUrl: string, cityLabel: string, cap = 16): RawSourceItem[] {
  let root: any;
  try { root = JSON.parse(rawBody); } catch { return []; }
  const products: DmartProduct[] = Array.isArray(root?.products) ? root.products : [];
  if (!products.length) return [];

  const out: RawSourceItem[] = [];
  const seen = new Set<string>();

  for (const p of products) {
    const productName = String(p?.name || '').trim();
    const skus = Array.isArray(p?.sKUs) ? p.sKUs : [];
    for (const sku of skus) {
      // availabilityType 'A' is the shop's own "available"; anything else is not sellable now.
      const available = String(sku?.availabilityType || '').toUpperCase() === 'A' && sku?.buyable !== false;
      const sale = num(sku?.priceSALE);
      if (!sale) continue; // a row with no price is not a price comparison
      const mrp = num(sku?.priceMRP);
      const skuName = String(sku?.name || productName).trim();
      const { base, pack } = splitSkuName(skuName, productName);
      if (!base) continue;
      const packLabel = String(sku?.variantTextValue || pack || '').trim();
      const id = String(sku?.skuUniqueID || sku?.articleNumber || '');
      const key = id || `${base}|${packLabel}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const url = p?.targetUrl
        ? `https://www.dmart.in${String(p.targetUrl).startsWith('/') ? '' : '/'}${p.targetUrl}`
        : `https://www.dmart.in/search?q=${encodeURIComponent(base)}`;
      const brand = String(p?.manufacturer || '').trim() || base.split(' ')[0];

      out.push(newRawItem(source, {
        title: `${base}${packLabel ? ` (${packLabel})` : ''}`.slice(0, 200),
        brand: brand || undefined,
        price: sale,
        listPrice: mrp && mrp > sale ? mrp : undefined,
        currency: 'INR',
        seller: 'DMart Ready',
        sellerUrl: url,
        availability: available ? 'in_stock' : 'out_of_stock',
        location: { city: cityLabel },
        attributes: {
          platform: 'DMart Ready',
          ...(packLabel ? { quantity: packLabel.slice(0, 60) } : {}),
          price_basis: `DMart Ready listing price (dmart.in)${cityLabel ? ` for ${cityLabel}` : ''}`,
          data_note: 'Price extracted from the DMart Ready search API; final price at checkout may vary',
        },
        identifiers: id ? { sku: id } : undefined,
        evidence: {
          sourceUrl: pageUrl,
          sourceReference: id,
          extractedFields: ['products[].name', 'sKUs[].priceSALE', 'sKUs[].priceMRP', 'sKUs[].variantTextValue', 'sKUs[].availabilityType'],
        },
      }));
      if (out.length >= cap) return out;
    }
  }
  return out;
}
