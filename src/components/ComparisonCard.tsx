import { brandLogoUrl, initials } from '../utils/brandLogo';
import { trackFunnel } from '../lib/funnel';
import { useGroceryCart } from '../context/GroceryCartContext';
import { cartKey } from '../lib/groceryCart';
import { movieVenueLine } from '../lib/movieVenue';
import React, { useRef, useState } from 'react';
import {
  Heart,
  Play,
  Share2,
  ChevronDown,
  ChevronUp,
  Star,
  ExternalLink,
  ShieldCheck,
  TrendingDown,
  Clock,
  Sparkles,
  MessageSquarePlus,
  ThumbsUp,
  Copy,
  Check,
  MapPin,
  Camera,
  ChevronLeft,
  ChevronRight,
  Scale,
  Plane,
} from 'lucide-react';
import { ComparisonItem, SellerQuote } from '../types';
import { useApp } from '../context/AppContext';
import { ImagePreviewModal } from './ImagePreviewModal';
import type { OfferGroup } from '../utils/offerGroups';

const DEFAULT_VERTICAL_IMAGES: Record<string, string> = {
  flights: 'https://images.unsplash.com/photo-1436491865332-7a61a109cc05?auto=format&fit=crop&w=600&q=80',
  hotels: 'https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=600&q=80',
  bus: 'https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?auto=format&fit=crop&w=600&q=80',
  ecommerce: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=600&q=80',
  food: 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?auto=format&fit=crop&w=600&q=80',
  grocery: 'https://images.unsplash.com/photo-1553279768-865429fa0078?auto=format&fit=crop&w=600&q=80',
  movie: 'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?auto=format&fit=crop&w=600&q=80',
  loans: 'https://images.unsplash.com/photo-1486406146926-c627a92ad1ab?auto=format&fit=crop&w=600&q=80',
  insurance: 'https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?auto=format&fit=crop&w=600&q=80',
  cab: 'https://images.unsplash.com/photo-1449965408869-eaa3f722e40d?auto=format&fit=crop&w=600&q=80',
};

// Real photo from the source page only. Items without one get a neutral branded
// placeholder (vertical monogram) — NEVER a generic stock photo that could be
// mistaken for the actual product (a mango photo is not Amul milk).
const PLACEHOLDER_SVG: Record<string, string> = {};
import { scaledImage } from '../utils/scaledImage';

function placeholderImage(vertical: string, title: string): string {
  const label = (vertical || 'item').slice(0, 8).toUpperCase();
  const text = title.slice(0, 24).replace(/&/g, 'and').replace(/</g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="267"><rect width="100%" height="100%" fill="#f1f5f9"/><text x="50%" y="42%" font-family="Arial" font-size="64" font-weight="bold" fill="#94a3b8" text-anchor="middle">${label}</text><text x="50%" y="62%" font-family="Arial" font-size="20" fill="#64748b" text-anchor="middle">${text}</text><text x="50%" y="80%" font-family="Arial" font-size="13" fill="#94a3b8" text-anchor="middle">photo not published by source</text></svg>`;
  return `data:image/svg+xml;base64,${typeof btoa === 'function' ? btoa(unescape(encodeURIComponent(svg))) : Buffer.from(svg).toString('base64')}`;
}
const getItemImage = (item: ComparisonItem): string => {
  if (item.imageUrl) return item.imageUrl;
  return placeholderImage(item.vertical, item.title);
};

const getLogoStyle = (item: ComparisonItem) => {
  if (item.logoBg && item.logoColor) {
    return { bg: item.logoBg, color: item.logoColor, tag: item.brandTag || 'Verified' };
  }
  const prov = item.provider.toLowerCase();
  if (prov.includes('spicejet')) return { bg: 'bg-red-600', color: 'text-white', tag: 'Direct Airline' };
  if (prov.includes('emirates')) return { bg: 'bg-red-700', color: 'text-amber-300', tag: 'Official Carrier' };
  if (prov.includes('indigo')) return { bg: 'bg-blue-900', color: 'text-white', tag: 'Direct Airline' };
  if (prov.includes('air india')) return { bg: 'bg-red-800', color: 'text-yellow-300', tag: 'Star Alliance' };
  if (prov.includes('intrcity')) return { bg: 'bg-amber-400', color: 'text-slate-900', tag: 'Smart AC Sleeper' };
  if (prov.includes('zingbus')) return { bg: 'bg-emerald-600', color: 'text-white', tag: 'Live GPS Coach' };
  if (prov.includes('nuego')) return { bg: 'bg-emerald-600', color: 'text-white', tag: '100% Electric EV' };
  if (prov.includes('hdfc')) return { bg: 'bg-blue-900', color: 'text-white', tag: 'RBI Bank' };
  if (prov.includes('sbi')) return { bg: 'bg-sky-800', color: 'text-white', tag: 'State Bank' };
  if (prov.includes('bajaj')) return { bg: 'bg-blue-950', color: 'text-white', tag: 'Pre-Approved' };
  if (prov.includes('policybazaar')) return { bg: 'bg-blue-700', color: 'text-white', tag: 'IRDAI Approved' };
  if (prov.includes('acko')) return { bg: 'bg-purple-800', color: 'text-white', tag: '100% Digital' };
  if (prov.includes('uber')) return { bg: 'bg-black', color: 'text-white', tag: 'Direct Dispatch' };
  if (prov.includes('ola')) return { bg: 'bg-lime-500', color: 'text-slate-950', tag: 'Zero Surge' };
  if (prov.includes('blusmart')) return { bg: 'bg-cyan-600', color: 'text-white', tag: '100% EV' };
  if (prov.includes('rapido')) return { bg: 'bg-amber-400', color: 'text-black', tag: 'Fast Pickup' };
  return { bg: 'bg-slate-900', color: 'text-white', tag: 'Verified' };
};

interface ComparisonCardProps {
  /** OWNER 28 Nov (PageSpeed 39 mobile, LCP 8.2 s): the largest element on a results page is the first
   *  card's photo, and it carried loading="lazy" like every other card - so the browser deferred exactly
   *  the image that decides LCP until layout was done. The first card asks for it eagerly at high priority;
   *  every later card stays lazy. */
  priority?: boolean;
  item?: ComparisonItem;
  /** Grouped mode: one product published by several websites = ONE card, cheapest on top. */
  group?: OfferGroup;
}

/** Movies (owner 22 Oct): show TIME + SEAT-CLASS-wise real prices on the card.
 *  specs.showtimes = [{time, theatre, areas:[{label, price}]}] from District/TicketNew live sessions.
 *  District publishes ISO times ("2026-10-23T06:30") — displayed as 12h clock; raw text passes through unchanged. */
function MovieShowtimes({ raw, linksRaw, cheapestRaw, theatreRowsRaw, groupBestPrice, groupBestSeller }: { raw: unknown; linksRaw?: unknown; cheapestRaw?: unknown; theatreRowsRaw?: unknown; groupBestPrice?: number; groupBestSeller?: string }) {
  let shows: any[] = [];
  try { const v = JSON.parse(String(raw || '[]')); if (Array.isArray(v)) shows = v; } catch { return null; }
  // A hall table can be published without a printed show list (both come from the same live
  // feed), so an empty show list must not take the table down with it.
  if (!shows.length) return theatreRowsRaw ? <MovieTheatreTable raw={theatreRowsRaw} /> : null;
  // Owner 28 Oct: each show links to ITS OWN seat map (sid/cid/mid/fid built server-side), so
  // the user books the cinema whose price they just read instead of hunting through a list.
  let links: Array<{ theatre?: string; time?: string; url?: string }> = [];
  try { const v = JSON.parse(String(linksRaw || '[]')); if (Array.isArray(v)) links = v; } catch { links = []; }
  let seatCheapest: { theatre?: string; time?: string; seatClass?: string; price?: number; url?: string; platform?: string } | null = null;
  try { const v = JSON.parse(String(cheapestRaw || 'null')); if (v && typeof v === 'object') seatCheapest = v; } catch { seatCheapest = null; }
  // OWNER 18 Nov ("best price 100 bolta hai, cheapest 180 bata raha hai … theatre ka naam v ho"): the line
  // advertised the card's best price while this one showed a higher seat minimum from another feed, and the
  // price the user clicked carried no cinema name. It now agrees with the advertised price, names the theatre
  // when a printed show carries exactly that price, and otherwise names the seller (never an unproven hall).
  const best = Number(groupBestPrice || 0);
  let cheapest = seatCheapest;
  if (best > 0 && (!seatCheapest || Number(seatCheapest.price || 0) > best)) {
    let picked: any = null;
    for (const sh of shows) {
      for (const a of (Array.isArray(sh?.areas) ? sh.areas : [])) {
        const p = Number(a?.price || 0);
        if (p > 0 && p <= best) { picked = { theatre: sh.theatre, time: sh.time, seatClass: a.label, price: p }; break; }
      }
      if (picked) break;
    }
    cheapest = picked
      ? { ...picked, platform: seatCheapest?.platform, url: seatCheapest?.url }
      : { price: best, theatre: String(groupBestSeller || ''), time: '', seatClass: 'listing price', platform: groupBestSeller, url: seatCheapest?.url };
  }
  const linkFor = (sh: any) =>
    (links.find((l) => String(l.theatre || '') === String(sh.theatre || '') && String(l.time || '') === String(sh.time || ''))?.url || '')
    || (cheapest && String(cheapest.theatre) === String(sh.theatre) && String(cheapest.time) === String(sh.time) ? String(cheapest.url || '') : '');
  const fmt = (t: string) => {
    const m = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})/.exec(String(t || ''));
    if (!m) return String(t || '');
    const h = Number(m[1]); const ap = h >= 12 ? 'PM' : 'AM'; const h12 = h % 12 || 12;
    return `${h12}:${m[2]} ${ap}`;
  };
  return (
    <div className="mt-1.5 space-y-1">
      {cheapest && (
        <a
          href={cheapest.url || undefined}
          target="_blank"
          rel="noreferrer nofollow"
          title={cheapest.url ? `Open the seat map for ${cheapest.theatre} ${cheapest.time}` : undefined}
          className={`flex flex-wrap items-baseline gap-1.5 rounded-lg border px-2 py-1.5 ${cheapest.url ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100' : 'border-slate-200 bg-slate-50'} transition-colors`}
        >
          <span className="text-[10px] font-bold uppercase tracking-wide text-emerald-700">Cheapest</span>
          <span className="text-[11px] font-black text-slate-900">₹{Number(cheapest.price || 0).toLocaleString('en-IN')}</span>
          {cheapest.seatClass && <span className="text-[10px] font-semibold text-slate-600">{cheapest.seatClass}</span>}
          <span className="text-[10.5px] text-slate-600 truncate min-w-0">{cheapest.theatre} · {fmt(cheapest.time || '')}</span>
          {cheapest.url && <span className="ml-auto text-[10px] font-bold text-emerald-700 whitespace-nowrap shrink-0">Seats →</span>}
        </a>
      )}
      {shows.slice(0, 3).map((sh: any, i: number) => {
        const href = linkFor(sh);
        const Row: any = href ? 'a' : 'div';
        return (
        <Row
          key={i}
          {...(href ? { href, target: '_blank', rel: 'noreferrer nofollow', title: `Book ${String(sh.theatre || '')} ${fmt(sh.time)} seats` } : {})}
          className={`flex flex-wrap items-center gap-1.5 text-[10.5px] min-w-0 ${href ? 'hover:bg-slate-50 rounded px-0.5' : ''}`}
        >
          <span className="px-1.5 py-0.5 rounded bg-red-600 text-white font-bold whitespace-nowrap shrink-0">{fmt(sh.time)}</span>
          <span className="text-slate-500 truncate min-w-0">{String(sh.theatre || '')}</span>
          {Array.isArray(sh.areas) && sh.areas.length > 0 && (
            <span className="ml-auto flex items-center gap-1 whitespace-nowrap shrink-0">
              {sh.areas.slice(0, 3).map((a: any, j: number) => (
                <span key={j} className="px-1 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-semibold">
                  {String(a.label || '')} ₹{a.price}
                </span>
              ))}
            </span>
          )}
        </Row>
        );
      })}
      <MovieTheatreTable raw={theatreRowsRaw} shows={shows} links={links} />
    </div>
  );
}

/** THEATRE TABLE (owner 30 Nov 2026: "data pura real time chahiye").
 *
 *  The comparison that actually moves a ticket price is hall to hall INSIDE one city, not
 *  platform to platform: District and TicketNew are one catalogue behind two domains, so a
 *  per-theatre cross-platform tie is the honest finding. specs.theatre_rows comes from the
 *  same live session feed that priced the card — one row per cinema, its own cheapest and
 *  dearest seat class for this film today, and how many shows it runs.
 *
 *  Renders only real rows: a hall with no published fare is dropped rather than shown as 0. */
function MovieTheatreTable({ raw, shows, links }: { raw: unknown; shows?: any[]; links?: Array<{ theatre?: string; time?: string; url?: string }> }) {
  const [open, setOpen] = useState(false);
  let rows: any[] = [];
  try { const v = JSON.parse(String(raw || '[]')); if (Array.isArray(v)) rows = v; } catch { rows = []; }
  rows = rows.filter((r) => r && r.theatre && Number(r.from) > 0);
  // FALLBACK (owner 30 Nov 2026: "make sure everything is deeplink"): when the server has not
  // published the table, build it from the showtimes the card already carries — same real data,
  // one row per hall, each hall's cheapest priced class, and that hall's own seat link.
  if (rows.length < 2 && Array.isArray(shows) && shows.length) {
    const byHall = new Map<string, any>();
    for (const sh of shows) {
      const theatre = String(sh?.theatre || '').trim();
      const areas = (Array.isArray(sh?.areas) ? sh.areas : []).filter((a: any) => Number(a?.price) > 0);
      if (!theatre || !areas.length) continue;
      let row = byHall.get(theatre);
      if (!row) {
        row = { theatre, from: Infinity, to: 0, shows: 0, times: [] as string[], url: '' };
        byHall.set(theatre, row);
      }
      row.shows += 1;
      if (sh?.time && row.times.length < 8 && !row.times.includes(String(sh.time))) row.times.push(String(sh.time));
      for (const a of areas) {
        row.from = Math.min(row.from, Number(a.price));
        row.to = Math.max(row.to, Number(a.price));
        if (Number(a.price) === row.from) {
          row.url = String(links?.find((l) => String(l.theatre || '') === theatre && String(l.time || '') === String(sh?.time || ''))?.url || row.url || '');
        }
      }
    }
    rows = [...byHall.values()]
      .filter((r) => Number.isFinite(r.from))
      .sort((a, b) => a.from - b.from || a.theatre.localeCompare(b.theatre));
  }
  if (rows.length < 2) return null;
  const shown = open ? rows.slice(0, 40) : rows.slice(0, 4);
  const inr = (n: any) => Number(n || 0).toLocaleString('en-IN');
  return (
    <div className="mt-1 rounded-lg border border-slate-200 bg-white overflow-hidden">
      <div className="flex items-center justify-between px-2 py-1 bg-slate-50 border-b border-slate-200">
        <span className="text-[10px] font-bold uppercase tracking-wide text-slate-600">Theatres · today</span>
        <span className="text-[10px] font-semibold text-slate-500">{rows.length} halls</span>
      </div>
      <ul className="divide-y divide-slate-100">
        {shown.map((r: any, i: number) => {
          // OWNER 30 Nov 2026 ("make sure everything is deeplink"): each hall row opens THAT
          // cinema's seat map, so the price just read is the price landed on.
          const href = String(r.url || '');
          const inner = (
            <>
              <span className="truncate min-w-0 flex-1 text-slate-700" title={String(r.theatre)}>{String(r.theatre)}</span>
              <span className="whitespace-nowrap shrink-0 font-semibold text-slate-500">
                {Number(r.shows) || 0} show{Number(r.shows) === 1 ? '' : 's'}
              </span>
              <span className="whitespace-nowrap shrink-0 font-black text-slate-900">
                ₹{inr(r.from)}{Number(r.to) > Number(r.from) ? `–₹${inr(r.to)}` : ''}
              </span>
              {href && <span className="whitespace-nowrap shrink-0 text-[10px] font-bold text-emerald-700">Seats →</span>}
            </>
          );
          return (
            <li key={i} className="min-w-0">
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer nofollow"
                  title={`Open the seat map for ${String(r.theatre)}`}
                  className="flex items-center gap-2 px-2 py-1 text-[10.5px] min-w-0 hover:bg-emerald-50"
                >
                  {inner}
                </a>
              ) : (
                <div className="flex items-center gap-2 px-2 py-1 text-[10.5px] min-w-0">{inner}</div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > 4 && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="w-full px-2 py-1 text-[10px] font-bold text-red-600 hover:bg-red-50 border-t border-slate-100"
        >
          {open ? 'Show less' : `Show all ${rows.length} theatres`}
        </button>
      )}
    </div>
  );
}

/** Flights (owner 24 Oct): the timing facts a comparison needs, rendered as a
 *  prominent strip: flight number + dep → arr clock + duration + stops. Renders
 *  only when the source published them (Ixigo/EMT/Yatra/Goibibo/Cleartrip/Kiwi);
 *  fare-calendar rows (Via/MMT) show nothing invented. */
function FlightInfoStrip({ specs }: { specs: Record<string, string> }) {
  const fn = specs['flight number'];
  // Some sellers publish '2026-10-31 07:15' — the strip shows the clock only.
  const hm = (v?: string) => String(v || '').replace(/^\d{4}-\d{2}-\d{2}[T ]/, '').replace(/:\d{2}$/, '');
  const dep = hm(specs['departure time']);
  const arr = hm(specs['arrival time']);
  const dur = specs['duration'];
  const stops = specs['stops'];
  if (!fn && !dep && !arr) return null;
  const stopLabel = stops !== undefined && stops !== '' ? (Number(stops) === 0 ? 'Non-stop' : `${stops} stop${Number(stops) > 1 ? 's' : ''}`) : '';
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {fn && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-bold tracking-wide">
          <Plane className="w-3 h-3" aria-hidden />
          <span>{fn}</span>
        </span>
      )}
      {(dep || arr) && (
        <span className="text-[13px] font-extrabold text-slate-900 tabular-nums">
          {dep || '--:--'} <span className="text-slate-400 font-bold">→</span> {arr || '--:--'}
        </span>
      )}
      {(dur || stopLabel) && (
        <span className="text-[11px] font-semibold text-slate-500">
          {[dur, stopLabel].filter(Boolean).join(' · ')}
        </span>
      )}
    </div>
  );
}

export const ComparisonCard: React.FC<ComparisonCardProps> = ({ item: itemProp, group, priority }) => {
  // In grouped mode the card is the product's richest listing, priced and linked by its CHEAPEST site.
  const item: ComparisonItem = group
    ? ({
        ...group.lead,
        primaryPrice: group.best.price,
        priceAvailable: group.best.priceAvailable,
        originalPrice: group.best.item.originalPrice,
        sellerQuotes: group.rows.flatMap((r) => r.item.sellerQuotes.slice(0, 1)).map((q, i) => ({ ...q, isLowest: i === 0 })),
      } as ComparisonItem)
    : (itemProp as ComparisonItem);
  // Owner 24 Oct: movie cards don't show the 'via {seller}' line — the seller is already
  // on the card's provider badge, so it appeared twice (ref image: 'via District by Zomato (Paytm)').
  const isMovieCard = ['movies','movie'].includes(String((item as any).vertical || '').toLowerCase());
  const siteRows = group && group.rows.length > 1 ? group.rows : [];
  const [compareOpen, setCompareOpen] = useState<boolean>(false);
  const {
    trackedItemIds,
    toggleTrackPrice,
    startRedirection,
    openReviewModal,
    openPriceAlertModal,
    openProductPage,
    userLocation,
    addToSmartCart,
  } = useApp();

  const [expanded, setExpanded] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'sellers' | 'trend' | 'reviews' | 'specs'>('sellers');
  const [copiedCoupon, setCopiedCoupon] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [showImagePreview, setShowImagePreview] = useState<boolean>(false);
  // Real gallery: the source's own photos of THIS listing (never other products).
  const gallery: string[] = Array.from(new Set([item.imageUrl, ...(item.images || [])].filter(Boolean) as string[]));
  const [photoIdx, setPhotoIdx] = useState<number>(0);
  // OWNER 27 Nov ("image ni aa raha"): a row can carry several photo URLs and the FIRST one can be dead (the KAS
  // Store ONDC bucket 404s one of its two). The card fell straight to a blank tile while a live photo sat next in
  // the same gallery, so the dead photo count is tracked and the next one is tried before giving up on real art.
  const deadPhotos = useRef(0);
  const photoSrc = gallery.length ? gallery[photoIdx % gallery.length] : getItemImage(item);
  const stepPhoto = (e: React.MouseEvent, d: number) => {
    e.stopPropagation();
    setPhotoIdx((i) => (i + d + gallery.length) % gallery.length);
  };
  const [logoImgOk, setLogoImgOk] = useState<boolean>(true);

  const isTracked = trackedItemIds.includes(item.id);
  // The cinema line for a movie card, resolved by the shared rule (src/lib/movieVenue.ts).
  const venueLine = isMovieCard
    ? movieVenueLine({
        showtimes: (item as any).specs?.showtimes,
        cheapestShow: (item as any).specs?.['cheapest show'] ?? (item as any).specs?.cheapest_show,
        theatres: (item as any).specs?.theatres,
        best: Number(item.primaryPrice || 0),
      })
    : '';
  const bestQuote = item.sellerQuotes.find((q) => q.isLowest) || item.sellerQuotes[0];
  // GROCERY (owner 20 Nov: "hr card pr partner website ka naam, order now button and add to cart"): every
  // grocery card names the partner it will be ordered from, carries an ADD/qty stepper, and its CTA says
  // exactly where it goes. The cart line keeps that partner, that pack size and the price the shopper saw.
  const groceryCart = useGroceryCart();
  const isGroceryCard = String(item.vertical || '').toLowerCase() === 'grocery';
  const groceryPartner = String(item.provider || bestQuote?.sellerName || '').trim();
  const groceryUnit = String(item.unit || '').replace(/^per\s+/i, '').trim();
  const groceryKey = isGroceryCard ? cartKey(item.title, groceryUnit, groceryPartner) : '';
  const groceryQty = isGroceryCard ? groceryCart.qtyOf(groceryKey) : 0;
  const addGroceryLine = () => {
    groceryCart.add({
      key: groceryKey,
      title: item.title,
      unit: groceryUnit,
      price: Number(item.primaryPrice) || 0,
      mrp: Number(item.originalPrice) || Number(item.primaryPrice) || 0,
      partner: groceryPartner || 'Partner',
      image: item.imageUrl || (item.images || [])[0],
      url: bestQuote?.url,
    });
  };

  // Loans, insurance & bank accounts carry no product photo: show the provider's
  // real logo tile (same idea as the flight rows' carrier logos) instead of a
  // placeholder image. Owner 21 Oct: the Account vertical must render exactly like
  // Loans/Insurance — a bank logo tile, never the 'photo not published' placeholder.
  const isAccountVertical = item.vertical === 'account';
  // Flights: the FlightInfoStrip carries fn + dep→arr + duration + stops; when it
  // renders, the generic features pill row would repeat the same facts — skip it.
  const _flightSpecs = ((item.specs as any) || {}) as Record<string, string>;
  const flightStripOn = item.vertical === 'flights'
    && !!(_flightSpecs['flight number'] || _flightSpecs['departure time'] || _flightSpecs['arrival time']);
  const isImageVertical = !['loans', 'insurance', 'account'].includes(item.vertical);
  // Bank-account savings rows carry the rate IN the unit ('% p.a. (highest slab)') —
  // a percentage, never rupees. Demat/current rows carry a rupee charge instead.
  const isAccountRate = String(item.unit || '').startsWith('%');
  // Loans / insurance / savings-account rows: a RATE (% p.a.), never rupees, and the
  // logo is the LENDER's/BANK's, not the listing site's.
  const isRateVertical = ['loans', 'insurance'].includes(item.vertical) || isAccountRate;
  // White lender-logo tile style for every finance vertical (incl. account demat rows).
  const isRateTile = isRateVertical || isAccountVertical;
  const lenderName = String(item.title || '').replace(/\b(personal|home|car|auto|business|gold|education|two[- ]wheeler|used car|property|loan|loans|insurance|health|term|life|motor|travel|savings|current|demat|trading|zero[- ]balance|account)s?\b/gi, ' ').replace(/\s+/g, ' ').trim() || item.provider;
  const lenderLogo = item.imageUrl && !/bankbazaar|paisabazaar|policybazaar/i.test(item.imageUrl) ? item.imageUrl : undefined;
  // Account rows name the bank in the title ('State Bank of India Savings Account'
  // -> 'State Bank of India'); its real favicon comes from the brand-domain map,
  // honestly falling back to initials when the brand is unknown (never a fake logo).
  const accountBrandName = isAccountVertical
    ? (String(item.title || '').replace(/\b(savings|current|demat|trading|zero[- ]?balance|account)s?\b/gi, ' ').replace(/\s+/g, ' ').trim() || undefined)
    : undefined;
  const accountBrandLogo = accountBrandName ? brandLogoUrl({ vertical: 'account', provider: accountBrandName, subtitle: '' } as Parameters<typeof brandLogoUrl>[0]) : undefined;
  // The tile's logo: the LENDER for loans/insurance, the BANK for accounts, the
  // carrier/site logo for flights/bus/cab.
  const tileLogoUrl = isAccountVertical ? accountBrandLogo : (isRateVertical ? lenderLogo : brandLogoUrl(item));
  const logoStyle = getLogoStyle(item);

  const handleShare = async (e: React.MouseEvent) => {
    e.stopPropagation();
    // Funnel step (owner 19 Nov): a share is the strongest organic signal we have, so it is measured.
    trackFunnel({ event: 'share', vertical: item.vertical, itemId: item.id, seller: item.provider, query: item.title });
    // OWNER 19 Nov (share previews): copying the current URL produced a link with no card on WhatsApp. The
    // server now signs what this card shows into /s/<token>, so the preview names the item, the price and the
    // seller, and says WHEN that price was seen. If minting fails, fall back to the page URL - never to nothing.
    let url = window.location.href;
    try {
      const res = await fetch('/api/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vertical: item.vertical,
          query: typeof item.specs?.query === 'string' ? item.specs.query : item.title,
          city: typeof item.specs?.city === 'string' ? item.specs.city : undefined,
          title: item.title,
          price: item.primaryPrice,
          seller: item.provider,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.url) url = data.url;
    } catch { /* keep the page URL */ }
    const priceText = isRateVertical
      ? `${item.primaryPrice}% p.a.`
      : `₹${(item.primaryPrice || 0).toLocaleString('en-IN')}`;
    const text = `Check out ${item.title} on Try1Second for ${priceText}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: item.title, text, url });
        return;
      }
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(`${text}: ${url}`);
        setShareCopied(true);
        setTimeout(() => setShareCopied(false), 2000);
      }
    } catch { /* the user dismissed the share sheet: not an error */ }
  };

  const handleCopyCoupon = (code: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(code);
      setCopiedCoupon(code);
      setTimeout(() => setCopiedCoupon(null), 2000);
    }
  };

  // Sparkline calculation for Price History
  const history = item.pricePrediction?.priceHistory || []; // empty history -> no chart, never synthetic
  const minPrice = history.length ? Math.min(...history.map((h) => h.price)) : item.primaryPrice;
  const maxPrice = history.length ? Math.max(...history.map((h) => h.price)) : item.primaryPrice;
  const priceRange = maxPrice - minPrice || 1;

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs hover:border-slate-300 transition-all overflow-hidden mb-4">
      {/* Main Card Row (Replicating Kayak Flight/Product Card) */}
      <div className="p-4 sm:p-5 flex flex-col md:flex-row md:flex-wrap items-stretch md:items-center justify-between gap-4">
        {/* Left & Center Information — min-w-0 lets it shrink when movie
            showtime pills are wide; without it the shrink-0 right zone is
            pushed past the card edge and the Select Deal CTA gets clipped
            (owner 25 Oct: movie card 'Select Deal' cut off on the right). */}
        <div className="flex-1 min-w-0">
          {/* Top Metadata & Utility Row */}
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                {item.category}
              </span>
              <span className="text-slate-300 font-light">·</span>
              {item.rating > 0 && (
              <span className="text-xs font-medium text-slate-600 flex items-center gap-1">
                <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-400" />
                <strong className="text-slate-900 font-bold">{item.rating}</strong>
                <span className="text-slate-400">({item.reviewCount.toLocaleString('en-IN')})</span>
              </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              

              {item.scrapedLocation ? (
                <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-full">
                  <MapPin className="w-3 h-3 text-red-500" />
                  <span className="truncate max-w-[140px]">{item.scrapedLocation}</span>
                </span>
              ) : (
                <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-sm">
                  Verified
                </span>
              )}

              {/* Heart Price Track Watchlist */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleTrackPrice(item.id);
                }}
                title={isTracked ? 'Stop tracking price' : 'Track price drops for this item'}
                className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                  isTracked
                    ? 'bg-rose-50 border-rose-200 text-rose-600'
                    : 'bg-white border-slate-200 text-slate-400 hover:text-slate-700'
                }`}
              >
                <Heart className={`w-4 h-4 ${isTracked ? 'fill-rose-500' : ''}`} />
              </button>

              {/* Share Button */}
              <button
                type="button"
                onClick={handleShare}
                title={shareCopied ? 'Link copied' : 'Share this deal'}
                className={`p-1.5 bg-white border rounded-lg transition-colors cursor-pointer ${
                  shareCopied ? 'border-emerald-300 text-emerald-600' : 'border-slate-200 text-slate-400 hover:text-slate-700'
                }`}
              >
                <Share2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Core Entity Row: Image Section for (Hotels, Ecom, Food, Grocery, Movies) OR Logo Section for (Flights, Bus, Loans, Insurance, Cab) */}
          {isImageVertical ? (
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
              {/* IMAGE SECTION */}
              <div
                onClick={() => setShowImagePreview(true)}
                title="Click to view full photo & gallery"
                className="w-full sm:w-48 md:w-52 h-40 sm:h-40 shrink-0 relative rounded-xl overflow-hidden border border-slate-200 group bg-white cursor-pointer"
              >
                <img
                  src={scaledImage(photoSrc, 480, 320) || photoSrc}
                  alt={item.title}
                  width={480}
                  height={320}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  loading={priority ? 'eager' : 'lazy'}
                  fetchPriority={priority ? 'high' : 'auto'}
                  decoding="async"
                  onError={(e) => {
                    const img = e.currentTarget as HTMLImageElement;
                    const raw = img.dataset.raw || '';
                    // wsrv.nl-sized art failed -> RAW CDN URL first (proxy-down degrade), then placeholder
                    if (raw && img.src !== raw) {
                      img.dataset.raw = '';
                      img.src = raw;
                      return;
                    }
                    if (gallery.length > 1 && deadPhotos.current < gallery.length - 1) {
                      deadPhotos.current += 1;
                      setPhotoIdx((i) => i + 1);
                      return;
                    }
                    img.onerror = null;
                    img.src = placeholderImage(item.vertical, item.title);
                  }}
                  data-raw={photoSrc}
                />
                {/* Honest vertical tag - describes the CATEGORY, never a claim we can't verify */}
                <div className="absolute top-2 left-2">
                  <span className="px-2 py-0.5 rounded-md bg-slate-900/75 backdrop-blur-xs text-white text-[10px] font-bold uppercase tracking-wider">
                    {({ 'hotels': 'Hotel', 'movie': 'Movie', 'movies': 'Movie', 'food': 'Food', 'grocery': 'Grocery',
                      'flights': 'Flight', 'bus': 'Bus', 'ecommerce': 'Product' } as Record<string, string>)[item.vertical] || item.vertical}
                  </span>
                </div>

                {/* Provider Pill Badge */}
                <div className="absolute top-2 right-2">
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-black tracking-wide shadow-xs bg-white/95 text-slate-800 border border-slate-200">
                    {brandLogoUrl(item) && (
                      <img src={brandLogoUrl(item)} alt="" width={14} height={14} className="w-3.5 h-3.5 object-contain" referrerPolicy="no-referrer" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
                    )}
                    <span className="max-w-[110px] truncate">{item.provider}</span>
                  </span>
                </div>

                {/* Gallery arrows + dots: only when the source published more than one photo */}
                {gallery.length > 1 && (
                  <>
                    <button type="button" onClick={(e) => stepPhoto(e, -1)} aria-label="Previous photo" className="absolute left-1.5 top-1/2 -translate-y-1/2 p-1 rounded-full bg-white/90 shadow cursor-pointer"><ChevronLeft className="w-4 h-4 text-slate-800" /></button>
                    <button type="button" onClick={(e) => stepPhoto(e, 1)} aria-label="Next photo" className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-full bg-white/90 shadow cursor-pointer"><ChevronRight className="w-4 h-4 text-slate-800" /></button>
                    <div className="absolute bottom-2 left-2 flex items-center gap-1">
                      {gallery.slice(0, 8).map((_, i) => (
                        <span key={i} className={`h-1.5 rounded-full transition-all ${i === photoIdx % gallery.length ? 'w-3 bg-white' : 'w-1.5 bg-white/60'}`} />
                      ))}
                    </div>
                  </>
                )}

                {/* View Photos Pill - only when the source actually published a photo */}
                {item.imageUrl && (
                  <div className="absolute bottom-2 right-2">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/60 backdrop-blur-xs text-white text-[10px] font-semibold group-hover:bg-orange-600 transition-colors">
                      <Camera className="w-3 h-3" />
                      <span>{gallery.length > 1 ? `${gallery.length} photos` : 'View photo'}</span>
                    </span>
                  </div>
                )}
              </div>

              {/* Text Info Beside Image */}
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-slate-900 leading-tight">
                  {item.title}
                </h3>
                {item.vertical === 'food' && (item.specs as any)?.restaurant && (
                  <p className="text-xs font-semibold text-slate-700 mt-0.5 flex items-center gap-1">
                    <span aria-hidden>🍽</span>
                    <span className="truncate">{(item.specs as any).restaurant}</span>
                    {(item.specs as any).area && <span className="text-slate-400 font-normal truncate">· {(item.specs as any).area}</span>}
                  </p>
                )}
                {!isMovieCard && (
                  <p className="text-xs text-slate-500 mt-0.5 font-medium">
                    via {item.subtitle}
                  </p>
                )}
                {item.description && (
                  <p className="text-[11px] text-slate-600 mt-1 leading-snug line-clamp-2">
                    {item.description}
                  </p>
                )}
                {['movies','movie'].includes((item as any).vertical) && (item.specs as any)?.showtimes && (
                  <MovieShowtimes
                    raw={(item.specs as any).showtimes}
                    linksRaw={(item.specs as any)['theatre links'] || (item.specs as any).theatre_links}
                    cheapestRaw={(item.specs as any)['cheapest show'] || (item.specs as any).cheapest_show}
                    theatreRowsRaw={(item.specs as any)['theatre rows'] || (item.specs as any).theatre_rows}
                    groupBestPrice={Number(((item as any).prices as any)?.finalPayablePrice || ((item as any).prices as any)?.effectivePrice || ((item as any).prices as any)?.basePrice || 0)}
                    groupBestSeller={String((item as any).seller || '')}
                  />
                )}

                {/* Hyper-local Pincode & GPS Delivery Badge */}
                {['food', 'grocery'].includes(item.vertical) && (
                  <div className="inline-flex items-center gap-1.5 px-2 py-0.5 mt-1 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800">
                    <MapPin className="w-3 h-3 text-emerald-600 shrink-0" />
                    <span>
                      {item.vertical === 'food'
                        ? `Delivering to ${userLocation.locality} (${userLocation.pincode}) in ~26 mins`
                        : `Dark Store servicing ${userLocation.pincode} · ETA 8-12 mins`}
                    </span>
                  </div>
                )}

                {/* Quick specs pill tags / badges (flights: replaced by FlightInfoStrip) */}
                {!flightStripOn && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-2">
                  {item.features.slice(0, 3).map((feat, i) => (
                    <span key={i} className="flex items-center gap-1">
                      {i > 0 && <span className="text-slate-300">·</span>}
                      <span>{feat}</span>
                    </span>
                  ))}
                </div>
                )}
                {item.vertical === 'flights' && (
                  <FlightInfoStrip specs={((item.specs as any) || {}) as Record<string, string>} />
                )}

                {/* Movie extras: trailer / IMDb / critics / theatres — real data only; chips render only when the source published them */}
                {['movies','movie'].includes(item.vertical) && (() => {
                  const sp: Record<string, string> = (item.specs as any) || {};
                  const trailer = sp['trailer url'] || sp['trailer_url'];
                  const imdb = sp['imdb rating'] || sp['imdb_rating'];
                  const critic = sp['critic rating'] || sp['critic_rating'];
                  const shows = sp['shows today'] || sp['shows_today'];
                  const theatresAll = (sp['theatres'] || '').split(' | ').filter(Boolean);
                  const theatres = theatresAll.slice(0, 3).join(' · ');
                  const criticHead = critic ? critic.split(' | ')[0] : '';
                  if (!trailer && !imdb && !criticHead && !shows && !theatres) return null;
                  return (
                    <div className="mt-2 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {trailer && String(trailer).startsWith('http') && (
                          <a
                            href={trailer}
                            target="_blank"
                            rel="noreferrer"
                            title="Official trailer (opens YouTube)"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold transition-colors"
                          >
                            <Play className="w-3 h-3 fill-white" />
                            Watch Trailer
                          </a>
                        )}
                        {imdb && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-bold" title={imdb}>
                            <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                            IMDb {imdb.split(' ')[0]}
                          </span>
                        )}
                        {criticHead && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-50 border border-slate-200 text-slate-700 text-[11px] font-bold" title={critic}>
                            <ThumbsUp className="w-3 h-3 text-slate-500" />
                            Critics {criticHead.split(' (')[0]}
                          </span>
                        )}
                        {shows && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-50 border border-slate-200 text-slate-600 text-[11px] font-semibold">
                            <Clock className="w-3 h-3 text-slate-400" />
                            {shows} shows today
                          </span>
                        )}
                      </div>
                      {theatres && (
                        <p className="flex items-start gap-1 text-[11px] text-slate-600 leading-snug">
                          <MapPin className="w-3 h-3 mt-0.5 shrink-0 text-orange-500" />
                          <span className="line-clamp-1">{theatres}{theatresAll.length > 3 ? ' and more' : ''}</span>
                        </p>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          ) : (
            <div className="flex items-start sm:items-center gap-4">
              {/* LOGO SECTION */}
              <div className="flex flex-col items-center justify-center shrink-0">
                <div
                  className={`${isRateTile ? 'w-20 h-20 sm:w-24 sm:h-24 bg-white text-slate-800' : `w-16 h-16 sm:w-20 sm:h-20 ${logoStyle.bg} ${logoStyle.color}`} rounded-2xl flex flex-col items-center justify-center font-black text-center shadow-2xs border border-slate-200/80 relative overflow-hidden transition-transform`}
                >
                  {tileLogoUrl && logoImgOk ? (
                    <img
                      src={tileLogoUrl}
                      alt={isAccountVertical ? (accountBrandName || item.title) : (isRateVertical ? lenderName : item.provider)}
                      className={isRateTile ? 'w-[88%] h-[70%] object-contain' : 'w-9 h-9 sm:w-10 sm:h-10 object-contain'}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      onError={() => setLogoImgOk(false)}
                    />
                  ) : isRateTile ? (
                    <span className="text-xl sm:text-2xl font-black tracking-tight leading-none text-slate-700">
                      {initials(isAccountVertical ? (accountBrandName || item.title) : lenderName)}
                    </span>
                  ) : (
                  <span className="text-sm sm:text-base font-black tracking-tight leading-none px-1">
                    {item.logoText || item.providerLogo || item.provider.substring(0, 3).toUpperCase()}
                  </span>
                  )}
                  {!isRateTile && (
                    <span className="text-[9px] uppercase tracking-wider opacity-85 mt-1 font-semibold truncate max-w-[65px] px-1">
                      {item.provider}
                    </span>
                  )}
                </div>
                <span className="text-[10px] font-bold text-slate-600 mt-1 px-1.5 py-0.5 rounded bg-slate-100 text-center max-w-[85px] truncate">
                  {item.brandTag || logoStyle.tag}
                </span>
              </div>

              {/* Text Info Beside Logo */}
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-slate-900 leading-tight">
                  {item.title}
                </h3>
                {!isMovieCard && (
                  <p className="text-xs text-slate-500 mt-0.5 font-medium">
                    via {item.subtitle}
                  </p>
                )}
                {item.description && (
                  <p className="text-[11px] text-slate-600 mt-1 leading-snug line-clamp-2">
                    {item.description}
                  </p>
                )}
                {['movies','movie'].includes((item as any).vertical) && (item.specs as any)?.showtimes && (
                  <MovieShowtimes
                    raw={(item.specs as any).showtimes}
                    linksRaw={(item.specs as any)['theatre links'] || (item.specs as any).theatre_links}
                    cheapestRaw={(item.specs as any)['cheapest show'] || (item.specs as any).cheapest_show}
                    theatreRowsRaw={(item.specs as any)['theatre rows'] || (item.specs as any).theatre_rows}
                    groupBestPrice={Number(((item as any).prices as any)?.finalPayablePrice || ((item as any).prices as any)?.effectivePrice || ((item as any).prices as any)?.basePrice || 0)}
                    groupBestSeller={String((item as any).seller || '')}
                  />
                )}

                {/* Hyper-local Pincode & GPS Delivery Badge for Cab */}
                {item.vertical === 'cab' && (
                  <div className="inline-flex items-center gap-1.5 px-2 py-0.5 mt-1 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800">
                    <MapPin className="w-3 h-3 text-emerald-600 shrink-0" />
                    <span>
                      Pickup area {userLocation.locality} ({userLocation.pincode})
                    </span>
                  </div>
                )}

                {/* Quick specs pill tags / badges (flights: replaced by FlightInfoStrip) */}
                {!flightStripOn && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-2">
                  {item.features.slice(0, 3).map((feat, i) => (
                    <span key={i} className="flex items-center gap-1">
                      {i > 0 && <span className="text-slate-300">·</span>}
                      <span>{feat}</span>
                    </span>
                  ))}
                </div>
                )}
                {item.vertical === 'flights' && (
                  <FlightInfoStrip specs={((item.specs as any) || {}) as Record<string, string>} />
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Zone: Price & Select CTA */}
        <div className="md:w-64 shrink-0 flex flex-col items-start md:items-end justify-center pt-3 md:pt-0 border-t md:border-t-0 md:border-l border-slate-100 md:pl-6">
          <div className="flex md:flex-col items-baseline md:items-end justify-between w-full md:w-auto gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                {item.priceAvailable === false || !item.primaryPrice ? (
                  <span className="text-sm font-bold text-slate-600" title="This source publishes schedules/availability but not a bookable fare. We never invent prices.">
                    Price on seller site
                  </span>
                ) : (
                  <span className="text-2xl font-extrabold text-slate-900 font-mono tracking-tight tabular-nums">
                    {isRateVertical ? `${item.primaryPrice}%` : `₹${item.primaryPrice.toLocaleString('en-IN')}`}
                  </span>
                )}
                {!isRateVertical && item.originalPrice > item.primaryPrice && (
                  <span className="text-xs text-slate-400 line-through tabular-nums font-mono">
                    ₹{item.originalPrice.toLocaleString('en-IN')}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-500 font-medium block md:text-right">
                {isRateVertical ? (item.vertical === 'loans' ? 'interest p.a. (starting)' : (item.unit || 'indicative rate')) : (item.unit || 'inclusive of taxes')}
              </span>
              {/* OWNER 18 Nov ("best price yaa cheapest price movie mai ... theatre ka naam v batao"): the headline
                  number belongs to a SELLER row, so the cinema was nowhere on the card. This line names the theatre
                  that actually carries that price; when no printed show carries it, it lists the real theatres the
                  source reports instead of inventing a hall (same rule as the CHEAPEST line and the app card). */}
              {isMovieCard && venueLine && (
                <span
                  className="text-[10.5px] text-slate-600 font-semibold block md:text-right truncate max-w-[15rem]"
                  title={venueLine}
                >
                  {venueLine}
                </span>
              )}
            </div>

            {/* Savings indicator */}
            {!isRateVertical && item.originalPrice > item.primaryPrice && (
              <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-sm">
                Save ₹{(item.originalPrice - item.primaryPrice).toLocaleString('en-IN')}
              </span>
            )}
          </div>

          {/* GROCERY (owner 20 Nov): the partner this card orders from, and a real add-to-cart stepper.
              ADD -> - 1 + , exactly like the store apps shoppers already use; the qty lives in the grocery
              cart (localStorage) so it survives a reload and shows up in the cart bar. */}
          {isGroceryCard && (
            <div className="shrink-0 flex flex-col items-end gap-1.5">
              <span
                className="text-[10px] font-extrabold uppercase tracking-wide text-slate-500"
                title={`This price is from ${groceryPartner || 'the partner'}`}
              >
                {groceryPartner || 'Partner'}
              </span>
              {groceryQty === 0 ? (
                <button
                  type="button"
                  onClick={addGroceryLine}
                  className="px-4 py-1.5 rounded-lg border-2 border-emerald-600 text-[11px] font-extrabold text-emerald-700 hover:bg-emerald-600 hover:text-white transition-colors cursor-pointer"
                >
                  ADD
                </button>
              ) : (
                <div className="flex items-center rounded-lg border-2 border-emerald-600 overflow-hidden">
                  <button
                    type="button"
                    aria-label="Remove one"
                    onClick={() => groceryCart.setQuantity(groceryKey, groceryQty - 1)}
                    className="px-2 py-1 text-[13px] font-black text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                  >
                    −
                  </button>
                  <span className="px-1.5 text-[11px] font-black text-emerald-700 min-w-4 text-center">{groceryQty}</span>
                  <button
                    type="button"
                    aria-label="Add one"
                    onClick={addGroceryLine}
                    className="px-2 py-1 text-[13px] font-black text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                  >
                    +
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Primary CTA (Kayak Orange Select Button) */}
          <div className="w-full mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => bestQuote && startRedirection(item, bestQuote)}
              className="flex-1 py-2.5 px-4 bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs rounded-lg shadow-xs hover:shadow-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>
                {item.vertical === 'loans'
                  ? 'Check Eligibility & Match'
                  : item.vertical === 'insurance'
                  ? 'Instant Policy Match'
                  : item.vertical === 'grocery'
                  ? (groceryPartner ? `Order on ${groceryPartner}` : 'Order Now')
                  : ['food', 'ecommerce'].includes(item.vertical)
                  ? 'Order Now'
                  : ['movies', 'movie'].includes(item.vertical)
                  ? 'Book Cheapest Seats'
                  : 'Select Deal'}
              </span>
              <span className="text-[10px] bg-white/20 font-bold px-1.5 py-0.2 rounded-full">
                {item.vertical === 'loans' || item.vertical === 'insurance'
                  ? 'Pre-Approved'
                  : ['movies', 'movie'].includes(item.vertical) && (item.specs as any)?.['book platform']
                  ? `${(item.specs as any)['book platform']} · Seats`
                  : 'Best Price'}
              </span>
            </button>

            {/* Compare: full in-site product page (gallery + all-store price table) */}
            {item.vertical === 'ecommerce' && (
              <button
                type="button"
                onClick={() =>
                    openProductPage({
                      query: item.title,
                      // The card's own quotes seed the comparison so every seller the
                      // engine already found for this product shows even if the fresh
                      // search flakes this attempt (circuit backoff).
                      seed: item.sellerQuotes.map((q) => ({
                        seller: q.sellerName, title: item.title, price: q.price,
                        listPrice: q.originalPrice, image: q.sellerLogo || (item.images as string[] | undefined)?.[0] || null,
                        url: q.url,
                      })),
                      gallery: item.images as string[] | undefined,
                    })}
                title="Compare this product across every store on one page"
                className="py-2.5 px-4 bg-blue-50 hover:bg-blue-100 text-blue-800 font-bold text-xs rounded-lg border border-blue-200 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Scale className="w-4 h-4" />
                Compare
              </button>
            )}

            {/* Expand details arrow */}
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              title={expanded ? 'Collapse details' : 'Compare sellers, price trend & reviews'}
              className="p-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors cursor-pointer"
            >
              {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>

          <div className="mt-1.5 flex items-center justify-between w-full text-[11px] text-slate-400">
            {!isMovieCard && <span>via {bestQuote?.sellerName || item.provider}</span>}
            <button
              onClick={() => setExpanded(true)}
              className="text-orange-600 hover:underline font-semibold"
            >
              {item.sellerQuotes.length} Sellers Compared
            </button>
          </div>
        </div>
      </div>

      {/* Expanded Accordion Drawer */}
      {expanded && (
        <div className="border-t border-slate-200 bg-slate-50/70 p-4 sm:p-5">
          {/* Drawer Navigation Tabs */}
          <div className="flex items-center gap-2 border-b border-slate-200 pb-3 mb-4 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('sellers')}
              className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                activeTab === 'sellers'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              Compare Sellers ({item.sellerQuotes.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('trend')}
              className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                activeTab === 'trend'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              Price History & Forecast
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('reviews')}
              className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                activeTab === 'reviews'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              User Reviews ({item.reviews.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('specs')}
              className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                activeTab === 'specs'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              Full Specifications
            </button>
          </div>

          {/* TAB 1: COMPARE ALL SELLERS TABLE */}
          {activeTab === 'sellers' && (
            <div className="space-y-2.5">
              <div className="text-xs text-slate-600 mb-2 flex items-center justify-between">
                <span>
                  All prices updated in real-time. Choose a seller to checkout at verified lowest price.
                </span>
                <span className="text-emerald-700 font-semibold text-[11px]">
                  ✓ Best Price Guarantee
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs bg-white rounded-lg border border-slate-200 overflow-hidden">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider font-semibold text-[11px]">
                    <tr>
                      <th className="py-2.5 px-3">Seller / Platform</th>
                      <th className="py-2.5 px-3">Price</th>
                      <th className="py-2.5 px-3">Delivery / ETA</th>
                      <th className="py-2.5 px-3">Available Offers & Coupon</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {item.sellerQuotes.map((quote) => {
                      const diff = quote.price - item.primaryPrice;
                      return (
                        <tr
                          key={quote.id}
                          className={`hover:bg-slate-50 transition-colors ${
                            quote.isLowest ? 'bg-orange-50/20' : ''
                          }`}
                        >
                          <td className="py-3 px-3">
                            <div className="font-bold text-slate-900 flex items-center gap-1.5">
                              <span>{quote.sellerName}</span>
                              {quote.isLiveScraped && (
                                <span className="text-[9px] font-bold text-emerald-800 bg-emerald-100 border border-emerald-300 px-1.5 py-0.2 rounded-full flex items-center gap-0.5">
                                  <span className="w-1 h-1 rounded-full bg-emerald-500 animate-pulse" />
                                  <span>Live</span>
                                </span>
                              )}
                              {quote.badge && (
                                <span className="text-[10px] font-semibold text-orange-700 bg-orange-100 px-1.5 py-0.2 rounded-sm">
                                  {quote.badge}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3">
                            <div className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                              {isRateVertical ? `${quote.price}%` : `₹${quote.price.toLocaleString('en-IN')}`}
                            </div>
                            {diff > 0 ? (
                              <span className="text-[10px] text-slate-400">
                                +{isRateVertical ? `${Math.round(diff * 100) / 100}%` : `₹${diff.toLocaleString('en-IN')}`}
                              </span>
                            ) : (
                              <span className="text-[10px] text-emerald-600 font-semibold">
                                Best Price
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-3 text-slate-600">
                            <div>{quote.deliveryOrEta || 'Standard'}</div>
                            {quote.scrapedLocation && (
                              <div className="text-[10px] text-emerald-700 font-medium">📍 {quote.scrapedLocation}</div>
                            )}
                          </td>

                          <td className="py-3 px-3">
                            <div className="space-y-1">
                              {quote.cashbackText && (
                                <div className="text-[11px] text-emerald-700 font-semibold">
                                  {quote.cashbackText}
                                </div>
                              )}
                              {quote.couponCode && (
                                <button
                                  type="button"
                                  onClick={(e) => handleCopyCoupon(quote.couponCode!, e)}
                                  className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 px-2 py-0.5 rounded-sm border border-slate-200 transition-colors"
                                >
                                  {copiedCoupon === quote.couponCode ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-600" />
                                      <span className="text-emerald-700 font-bold">Copied!</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3 text-slate-400" />
                                      <span>{quote.couponCode}</span>
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => startRedirection(item, quote)}
                              className="py-1.5 px-3 bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs rounded-md shadow-2xs transition-colors inline-flex items-center gap-1 cursor-pointer"
                            >
                              <span>
                                {item.vertical === 'loans'
                                  ? 'Check Eligibility'
                                  : item.vertical === 'insurance'
                                  ? 'Instant Match'
                                  : ['food', 'grocery', 'ecommerce'].includes(item.vertical)
                                  ? 'Order Now'
                                  : 'Select Deal'}
                              </span>
                              <span className="text-[10px] text-orange-300 font-bold">
                                {item.vertical === 'loans' || item.vertical === 'insurance' ? 'Instant' : 'Direct'}
                              </span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: PRICE TREND & PREDICTION CHART */}
          {activeTab === 'trend' && (
            <div className="bg-white rounded-lg border border-slate-200 p-4">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 mb-4 pb-3 border-b border-slate-100">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">
                    Real-time Price History (Last 30 Days)
                  </h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Historical Low: <strong className="text-emerald-600 font-mono">₹{item.pricePrediction.historicalLow.toLocaleString('en-IN')}</strong> · Historical High: <strong className="text-slate-700 font-mono">₹{item.pricePrediction.historicalHigh.toLocaleString('en-IN')}</strong>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => openPriceAlertModal(item)}
                  className="px-3 py-1.5 text-xs font-semibold text-orange-700 bg-orange-50 hover:bg-orange-100 border border-orange-200 rounded-lg transition-colors cursor-pointer"
                >
                  Set Custom Target Alert
                </button>
              </div>

              {/* Sparkline Price Graph */}
              <div className="py-2">
                <div className="h-32 w-full flex items-end gap-3 sm:gap-6 pt-6 pb-2 px-2">
                  {history.map((pt, index) => {
                    const heightPercent = Math.max(
                      15,
                      Math.min(100, Math.round(((pt.price - minPrice) / priceRange) * 80 + 20))
                    );
                    const isLatest = index === history.length - 1;

                    return (
                      <div
                        key={index}
                        className="flex-1 flex flex-col items-center gap-1.5 group relative"
                      >
                        {/* Tooltip on Hover */}
                        <div className="absolute -top-7 opacity-0 group-hover:opacity-100 transition-opacity bg-slate-900 text-white text-[10px] py-0.5 px-1.5 rounded-sm whitespace-nowrap pointer-events-none z-10 font-mono">
                          ₹{pt.price.toLocaleString('en-IN')}
                        </div>

                        <div className="w-full flex items-end justify-center h-20">
                          <div
                            style={{ height: `${heightPercent}%` }}
                            className={`w-full max-w-[28px] rounded-t-md transition-all ${
                              isLatest
                                ? 'bg-orange-500 shadow-xs'
                                : 'bg-slate-200 group-hover:bg-slate-300'
                            }`}
                          />
                        </div>

                        <span className="text-[10px] text-slate-500 whitespace-nowrap font-medium">
                          {pt.date}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Advice Box */}
              <div className="mt-3 p-3 bg-slate-50 rounded-lg text-xs text-slate-700 border border-slate-100 flex items-start gap-2">
                <Sparkles className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
                <div>
                  <strong className="text-slate-900 block font-bold mb-0.5">
                    {item.pricePrediction.headline}
                  </strong>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    {item.pricePrediction.details}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: VERIFIED USER REVIEWS */}
          {activeTab === 'reviews' && (
            <div className="bg-white rounded-lg border border-slate-200 p-4 space-y-4">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-2xl font-black text-slate-900 font-mono">
                      {item.rating}
                    </span>
                    <div className="flex items-center">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <Star
                          key={s}
                          className={`w-4 h-4 ${
                            s <= Math.round(item.rating)
                              ? 'text-amber-500 fill-amber-400'
                              : 'text-slate-200'
                          }`}
                        />
                      ))}
                    </div>
                    <span className="text-xs text-slate-500 font-medium">
                      Based on {item.reviewCount.toLocaleString('en-IN')} verified customer experiences
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 italic">
                    "{item.sentimentSummary}"
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => openReviewModal(item)}
                  className="px-3.5 py-2 bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  <span>Write Review (+2 Pts)</span>
                </button>
              </div>

              {/* Criteria Scorecard */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 pb-3">
                {item.criteriaRatings.length > 0 && item.criteriaRatings.map((crit, i) => (
                  <div key={i} className="bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                    <div className="text-[11px] text-slate-500 font-medium truncate">
                      {crit.name}
                    </div>
                    <div className="text-sm font-bold text-slate-900 font-mono mt-0.5">
                      {crit.score} / 5.0
                    </div>
                  </div>
                ))}
              </div>

              {/* Reviews List */}
              <div className="space-y-3 pt-2">
                <h5 className="text-xs font-bold text-slate-900 uppercase tracking-wider text-[11px]">
                  Recent Verified Community Reviews
                </h5>

                {item.reviews.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">No reviews yet. Be the first to review!</p>
                ) : (
                  item.reviews.map((rev) => (
                    <div
                      key={rev.id}
                      className="p-3.5 rounded-lg border border-slate-100 bg-slate-50/50 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900">{rev.author}</span>
                          {rev.verifiedPurchase && (
                            <span className="text-[10px] text-emerald-700 font-semibold bg-emerald-50 px-1.5 py-0.2 rounded-sm flex items-center gap-0.5">
                              <ShieldCheck className="w-3 h-3 text-emerald-600" />
                              Verified
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-400">{rev.date}</span>
                      </div>

                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star
                            key={s}
                            className={`w-3 h-3 ${
                              s <= rev.rating
                                ? 'text-amber-500 fill-amber-400'
                                : 'text-slate-200'
                            }`}
                          />
                        ))}
                        <strong className="text-xs text-slate-800 ml-1.5">{rev.title}</strong>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">{rev.comment}</p>

                      {(rev.pros || rev.cons) && (
                        <div className="text-[11px] pt-1 space-y-0.5 text-slate-500">
                          {rev.pros && (
                            <div>
                              <strong className="text-emerald-700">Pros:</strong> {rev.pros}
                            </div>
                          )}
                          {rev.cons && (
                            <div>
                              <strong className="text-rose-600">Cons:</strong> {rev.cons}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB 4: SPECIFICATIONS */}
          {activeTab === 'specs' && (
            <div className="bg-white rounded-lg border border-slate-200 p-4">
              <h4 className="text-xs font-bold text-slate-900 mb-3">
                Full Technical & Route Parameters
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {Object.entries(item.specs).filter(([key]) => !/trailer[_ ]url/i.test(key)).map(([key, value]) => (
                  <div
                    key={key}
                    className="flex items-start justify-between py-1.5 border-b border-slate-100"
                  >
                    <span className="text-slate-500 font-medium">{key}</span>
                    <span className="text-slate-900 font-semibold text-right max-w-[60%]">
                      {value}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* One product, several websites: cheapest is the card price; the arrow lists every site (cheapest first). */}
      {siteRows.length > 1 && (
        <>
          <button
            type="button"
            onClick={() => setCompareOpen((o) => !o)}
            className="w-full flex items-center justify-between px-4 sm:px-5 py-2.5 border-t border-slate-100 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <span>
              Compare {siteRows.length} websites
              {group?.highest && group.highest > group.best.price && !isRateVertical
                ? ` · save up to ₹${(group.highest - group.best.price).toLocaleString('en-IN')}`
                : ''}
            </span>
            <ChevronDown className={`w-4 h-4 transition-transform ${compareOpen ? 'rotate-180' : ''}`} />
          </button>
          {compareOpen && (
            <div className="border-t border-slate-100 divide-y divide-slate-100">
              {siteRows.map((r, i) => {
                const q = r.item.sellerQuotes.find((x) => x.isLowest) || r.item.sellerQuotes[0];
                // Savings-account rates are percentages (unit starts with '%'); demat/current rows are rupees.
                const isRate = isRateVertical;
                return (
                  <div key={r.item.id + i} className="flex items-center gap-3 px-4 sm:px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-slate-800 truncate">{r.site}</p>
                      {i === 0 && r.priceAvailable && (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">Lowest price</span>
                      )}
                    </div>
                    <p className={`text-base font-black ${i === 0 && r.priceAvailable ? 'text-emerald-700' : 'text-slate-900'}`}>
                      {!r.priceAvailable
                        ? ((r.item.specs?.['price basis'] ?? r.item.specs?.['price_basis']) === 'app_only_fares' ? 'Fare on app' : 'Price on site')
                        : isRate ? `${r.price}%` : `₹${r.price.toLocaleString('en-IN')}`}
                    </p>
                    <button
                      type="button"
                      disabled={!q}
                      onClick={() => q && startRedirection(r.item, q)}
                      className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-black flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <span>View</span><ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Lightbox Photo Preview Modal for Image Verticals */}
      {showImagePreview && isImageVertical && (
        <ImagePreviewModal
          item={item}
          onClose={() => setShowImagePreview(false)}
          onSelectDeal={(quote) => startRedirection(item, quote)}
        />
      )}
    </div>
  );
};
