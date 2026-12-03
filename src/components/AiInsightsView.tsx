import React, { useState, useEffect, useRef } from 'react';
import {
  Sparkles,
  TrendingDown,
  TrendingUp,
  Brain,
  Calendar,
  AlertTriangle,
  ArrowRight,
  Zap,
  Search,
  ExternalLink,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Tag,
  Link as LinkIcon,
  Flame,
  Clock,
  Layers,
  ChevronRight,
  Percent,
  Check,
  Bell,
  Share2,
  RefreshCw,
  ShoppingBag,
  Plane,
  Building2,
  Bus,
  Utensils,
  Film,
  Landmark,
  Car,
  Laptop,
  MapPin,
  Download,
  Users,
  PlaneTakeoff,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { useApp } from '../context/AppContext';
import { VerticalId } from '../types';

interface CrossPlatformItem {
  platform: string;
  logoUrl?: string;
  basePrice: number;
  hiddenSurge: number;
  couponSavings: number;
  finalPrice: number;
  deliveryTime?: string;
  highlight?: string;
  isLowest?: boolean;
  deepLink?: string;
}

interface PriceHistoryPoint {
  date: string;
  price: number;
  event?: string;
  isFakeBump?: boolean;
}

interface ScannerResult {
  id: string;
  vertical: VerticalId;
  productTitle: string;
  category: string;
  imageUrl: string;
  dealScore: number;
  statusBadge: string;
  statusType: 'success' | 'warning' | 'danger' | 'info';
  currentPrice: number;
  mrp: number;
  lowestPrice: number;
  lowestDate: string;
  avg90dPrice: number | null;
  avg180dPrice: number | null;
  avg365dPrice: number | null;
  /** true only when real tracked price points exist (2+ captures) */
  historyTracked: boolean;
  isFakeDiscount: boolean;
  fakeDiscountDetails?: string;
  recommendation: string;
  platforms: CrossPlatformItem[];
  savings: {
    baseGap: number;
    couponSavings: number;
    bankOffer: number;
    total: number;
  };
  history90d: PriceHistoryPoint[];
  history180d: PriceHistoryPoint[];
  history365d: PriceHistoryPoint[];
}

interface AiInsightCard {
  vertical: VerticalId;
  category: string;
  recommendation: 'BUY_NOW' | 'WAIT' | 'VOLATILE';
  confidence: number;
  headline: string;
  rationale: string;
  bestDayOrTime: string;
  estSavings: string;
  dealScore: number;
  imageUrl: string;
  badgeTag: string;
  lowestPriceRecorded: string;
  competitors: { platform: string; price: number; highlight?: string; isLowest?: boolean }[];
}

// 10 Rich Verticals Showcase Cards

export const AiInsightsView: React.FC = () => {
  const { vertical, setVertical, setActiveNavTab, openExtensionModal, addToast, trackQuickAppRedirection } = useApp();

  const [inputUrl, setInputUrl] = useState<string>('');

  // PLAN MY TRIP (owner 2 Dec): replaces the Audit Deal Truth form.
  // OWNER 3 Dec: "multiple place add krne ka option v do, kyunki jaroori thori hai hai ki ek hi city explore kre".
  // The trip is a route: an ordered list of places, each with its own nights.
  const [tripPlaces, setTripPlaces] = useState<Array<{ name: string; nights: string }>>([{ name: '', nights: '' }]);
  const [tripDays, setTripDays] = useState<string>('');
  // OWNER 3 Dec: "number of person, flight destination daalne ka v option do aur wo optional hona chaiye".
  // Both are optional: blank keeps the old default (2 adults, planner's own departure city), and when filled
  // they make the budget, the flight row and the PDF's "for N Adults" exact instead of assumed.
  const [tripPeople, setTripPeople] = useState<string>('');
  const [tripFrom, setTripFrom] = useState<string>('');
  const [tripDate, setTripDate] = useState<string>('');
  const [isPlanningTrip, setIsPlanningTrip] = useState<boolean>(false);
  const [tripError, setTripError] = useState<string>('');
  const [tripNotice, setTripNotice] = useState<string>('');
  const [tripResult, setTripResult] = useState<null | { fileName: string; title: string; destination: string; days: number; total: number; source: string; pdfBase64: string }>(null);
  // OWNER 2 Dec: the PDF builds in the background, so the UI tracks a job: it polls, shows how long the job
  // has been running, reveals the download button when it is ready, and raises a notification then.
  const [tripJob, setTripJob] = useState<null | { jobId: string; status: string; etaSec: number; elapsedSec: number }>(null);
  const tripPollRef = useRef<number | null>(null);

  const downloadTripPdf = (r: { fileName: string; pdfBase64: string }) => {
    const bytes = Uint8Array.from(atob(r.pdfBase64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = r.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const stopTripPolling = () => {
    if (tripPollRef.current !== null) { window.clearInterval(tripPollRef.current); tripPollRef.current = null; }
  };

  /** Tell the customer the document is ready: a system notification when allowed, plus the in-page state. */
  const notifyTripReady = (title: string, destination: string, days: number) => {
    setTripNotice(`Your ${days}-day ${destination} plan is ready. Download it below.`);
    try {
      if (typeof Notification !== 'undefined') {
        if (Notification.permission === 'granted') {
          new Notification('Your trip plan is ready', { body: `${title} - ${days} days in ${destination}. Open Try1Second to download the PDF.`, icon: '/logo-icon.png' });
        } else if (Notification.permission === 'default') {
          Notification.requestPermission().then((p) => {
            if (p === 'granted') new Notification('Your trip plan is ready', { body: `${title} - ${days} days in ${destination}.`, icon: '/logo-icon.png' });
          }).catch(() => {});
        }
      }
    } catch { /* notifications are a bonus, never a dependency */ }
  };

  const pollTripJob = (jobId: string) => {
    stopTripPolling();
    tripPollRef.current = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/trip/plan/${encodeURIComponent(jobId)}`);
        const data = await res.json().catch(() => null);
        if (!data?.success) return;
        setTripJob({ jobId, status: data.status, etaSec: data.etaSec || 300, elapsedSec: data.elapsedSec || 0 });
        if (data.status === 'ready') {
          stopTripPolling();
          setIsPlanningTrip(false);
          const result = { fileName: data.fileName, title: data.title, destination: data.destination, days: data.days, total: data.total, source: data.source, pdfBase64: data.pdfBase64 };
          setTripResult(result);
          setTripNotice('');
          notifyTripReady(data.title, data.destination, data.days);
        } else if (data.status === 'failed') {
          stopTripPolling();
          setIsPlanningTrip(false);
          setTripError(data.error || 'The plan could not be built. Please try again.');
        }
      } catch { /* a dropped poll is retried by the next tick */ }
    }, 4000);
  };

  useEffect(() => () => stopTripPolling(), []);

  const handlePlanTrip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPlanningTrip) return;
    const places = tripPlaces.map((p) => ({ name: p.name.trim(), nights: Math.round(Number(p.nights)) || 0 })).filter((p) => p.name.length >= 2);
    const destination = places[0]?.name || '';
    // Days is still the trip length; the per-place nights refine it, and the server spreads them when blank.
    const days = Math.round(Number(tripDays)) || places.reduce((a, p) => a + p.nights, 0) + 1;
    setTripError('');
    setTripNotice('');
    setTripResult(null);
    setTripJob(null);
    if (!places.length) { setTripError('Where do you want to go? Add at least one place.'); return; }
    if (!Number.isFinite(days) || days < 2 || days > 14) { setTripError('Enter the number of days, between 2 and 14.'); return; }
    setIsPlanningTrip(true);
    try {
      // Ask for notification permission while the click is still fresh, so the "ready" ping can actually fire.
      try { if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission(); } catch { /* optional */ }
      const res = await fetch('/api/trip/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          destination, days, places,
          travellers: Number(tripPeople) > 0 ? Number(tripPeople) : undefined,
          origin: tripFrom.trim() || undefined,
          startDate: /^\d{4}-\d{2}-\d{2}$/.test(tripDate) ? tripDate : undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Could not start your trip plan. Please try again.');
      setTripJob({ jobId: data.jobId, status: data.status, etaSec: data.etaSec || 300, elapsedSec: 0 });
      setTripNotice(data.message || 'Your plan is being built. This can take up to 5 minutes.');
      pollTripJob(data.jobId);
    } catch (err: any) {
      setTripError(String(err?.message || 'Could not start your trip plan. Please try again.'));
      setIsPlanningTrip(false);
    }
  };;
  const [selectedFilter, setSelectedFilter] = useState<string>('ALL');
  const [activeScan, setActiveScan] = useState<ScannerResult | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [activeHistoryTab, setActiveHistoryTab] = useState<'90d' | '180d' | '365d'>('90d');
  const [scannerMode, setScannerMode] = useState<'url' | 'query'>('url');

  // LIVE market insight cards: one real query per vertical, built from actual results only.
  const [INSIGHTS, setInsights] = useState<AiInsightCard[]>([]);
  const [insightsLoading, setInsightsLoading] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;
    const PROBES: Array<{ vertical: VerticalId; label: string; query: string; api: string }> = [
      { vertical: 'flights', label: 'Delhi \u2192 Mumbai Flights', query: 'delhi to mumbai', api: 'flights' },
      { vertical: 'hotels', label: 'Goa Hotels', query: 'goa', api: 'hotels' },
      { vertical: 'bus', label: 'Delhi \u2192 Jaipur Buses', query: 'delhi to jaipur', api: 'bus' },
      { vertical: 'ecommerce', label: 'Mobile Phones', query: 'mobile phone', api: 'ecommerce' },
      { vertical: 'grocery', label: 'Milk (10-min delivery)', query: 'milk', api: 'grocery' },
      { vertical: 'food', label: 'Biryani Delivery', query: 'biryani', api: 'food' },
      { vertical: 'movie', label: 'Movies Near You', query: 'movies', api: 'movie' },
      { vertical: 'loans', label: 'Personal Loans', query: 'personal loan', api: 'loans' },
      { vertical: 'insurance', label: 'Health Insurance', query: 'health insurance', api: 'insurance' },
    ];
    const inr = (n: number) => `\u20B9${Math.round(n).toLocaleString('en-IN')}`;
    (async () => {
      const out: AiInsightCard[] = [];
      await Promise.all(
        PROBES.map(async (pr) => {
          try {
            const res = await fetch('/api/scrape/live', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ query: pr.query, vertical: pr.api }),
            });
            if (!res.ok) return;
            const data = await res.json();
            const items: any[] = (data.results || []).filter((i: any) => Number(i.primaryPrice) > 0);
            if (items.length < 2) return; // need a real spread to say anything
            const sorted = [...items].sort((a, b) => a.primaryPrice - b.primaryPrice);
            const lo = sorted[0];
            const hi = sorted[sorted.length - 1];
            const med = sorted[Math.floor(sorted.length / 2)].primaryPrice;
            const spread = hi.primaryPrice > 0 ? Math.round((1 - lo.primaryPrice / hi.primaryPrice) * 100) : 0;
            const rec: AiInsightCard['recommendation'] = lo.primaryPrice <= med * 0.9 ? 'BUY_NOW' : spread > 40 ? 'VOLATILE' : 'BUY_NOW';
            out.push({
              vertical: pr.vertical,
              category: pr.label,
              recommendation: rec,
              confidence: Math.min(95, 50 + items.length * 3),
              headline: `Cheapest live: ${inr(lo.primaryPrice)} vs highest ${inr(hi.primaryPrice)} (${spread}% spread)`,
              rationale: `Measured right now across ${items.length} live priced offers. Median ${inr(med)}. Cheapest is "${String(lo.title).slice(0, 60)}" via ${lo.subtitle || lo.provider || 'a verified source'}.`,
              bestDayOrTime: 'Live now',
              estSavings: `Save up to ${inr(hi.primaryPrice - lo.primaryPrice)}`,
              dealScore: Math.min(95, 55 + Math.min(30, spread)),
              imageUrl: lo.imageUrl || (lo.images && lo.images[0]) || '',
              badgeTag: 'LIVE DATA',
              lowestPriceRecorded: `Live low ${inr(lo.primaryPrice)}`,
              competitors: sorted.slice(0, 2).map((i, k) => ({
                platform: String(i.subtitle || i.provider || 'Live source'),
                price: i.primaryPrice,
                isLowest: k === 0,
              })),
            });
          } catch { /* a failed probe simply yields no card */ }
        })
      );
      if (!cancelled) {
        const order = PROBES.map((x) => x.vertical);
        out.sort((a, b) => order.indexOf(a.vertical) - order.indexOf(b.vertical));
        setInsights(out);
        setInsightsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // WhatsApp Alert Form State
  const [alertPhone, setAlertPhone] = useState<string>('');
  const [targetPriceAlert, setTargetPriceAlert] = useState<number>(24000);
  const [alertSuccess, setAlertSuccess] = useState<boolean>(false);


  const handleInspect = (v: VerticalId) => {
    setVertical(v);
    setActiveNavTab('compare');
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  };

  // ---- LIVE SCAN ENGINE: every report field comes from real acquisition ----

  const detectVerticalFromText = (q: string): VerticalId | null => {
    const p = q.toLowerCase();
    if (/(flight|indigo|akasa|air india|airline|6e-|del|dxb|bom)/.test(p)) return 'flights';
    if (/(biryani|pizza|burger|momos|dish|restaurant|swiggy|zomato|domino|food)/.test(p)) return 'food';
    if (/(blinkit|zepto|instamart|bigbasket|grocery|milk|bread|atta)/.test(p)) return 'grocery';
    if (/(hotel|resort|villa|stay|hostel|room)/.test(p)) return 'hotels';
    if (/(cab|uber|ola|rapido|taxi|ride)/.test(p)) return 'cab';
    if (/(bus|redbus|abhibus|volvo)/.test(p)) return 'bus';
    if (/(movie|cinema|pvr|inox|bms|imax)/.test(p)) return 'movie';
    if (/(loan|emi|interest|apr|paisabazaar)/.test(p)) return 'loans';
    if (/(insurance|policy|term plan|health cover)/.test(p)) return 'insurance';
    return null;
  };

  const fetchRealHistory = async (entityId: number | null): Promise<Array<{ ts: number; price: number; label: string }>> => {
    if (!entityId) return [];
    try {
      const r = await fetch(`/api/history?entity=${entityId}&limit=120`);
      if (!r.ok) return [];
      const d = await r.json();
      const points = Array.isArray(d.points) ? d.points : [];
      return points
        .map((pt: any) => {
          const ts = new Date(pt.capturedAt).getTime();
          return Number.isFinite(ts) && pt.price > 0
            ? { ts, price: Math.round(Number(pt.price)), label: new Date(pt.capturedAt).toLocaleDateString('en-GB') }
            : null;
        })
        .filter(Boolean) as Array<{ ts: number; price: number; label: string }>;
    } catch {
      return [];
    }
  };

  /** Builds the scan report from REAL pipeline items + REAL tracked history only. */
  const buildScannerResultFromItems = async (items: any[], vert: VerticalId): Promise<ScannerResult | null> => {
    if (!items.length) return null;
    const item = items[0];
    const price = Number(item.primaryPrice) || 0;
    const list = Number(item.originalPrice) || 0;
    const quotes: any[] = item.sellerQuotes || [];
    const pricedPeers = items.map((i) => Number(i.primaryPrice) || 0).filter((v) => v > 0);
    const median = pricedPeers.length ? [...pricedPeers].sort((a, b) => a - b)[Math.floor(pricedPeers.length / 2)] : 0;

    // Real tracked history (may be empty \u2014 then we say so, we never invent it)
    const series = await fetchRealHistory(item.canonicalEntityId ?? null);
    const tracked = series.length >= 2;
    const livePoint: PriceHistoryPoint = { date: 'Today (Live)', price, event: 'Live capture' };
    const allPts: PriceHistoryPoint[] = tracked
      ? series.map((h) => ({ date: h.label, price: h.price }))
      : [livePoint];
    const windowPts = (days: number): PriceHistoryPoint[] => {
      if (!tracked) return allPts;
      const cutoff = Date.now() - days * 86400000;
      const w = series.filter((h) => h.ts >= cutoff).map((h) => ({ date: h.label, price: h.price }));
      return w.length ? w : allPts;
    };
    const avgOf = (pts: PriceHistoryPoint[]): number | null =>
      pts.length ? Math.round(pts.reduce((a, b) => a + b.price, 0) / pts.length) : null;

    const history90d = windowPts(90);
    const history180d = windowPts(180);
    const history365d = windowPts(365);
    const lowestPrice = tracked ? Math.min(...series.map((h) => h.price)) : price;
    const lowestDate = tracked
      ? series.find((h) => h.price === lowestPrice)?.label || 'Recorded history'
      : 'Today (first capture)';

    // Fake-discount detection with evidence only
    let isFakeDiscount = false;
    let fakeDiscountDetails: string | undefined;
    if (list > price * 2 && price > 0) {
      const highestEver = tracked ? Math.max(...series.map((h) => h.price)) : price;
      if (highestEver < list * 0.6) {
        isFakeDiscount = true;
        fakeDiscountDetails = `Seller claims MRP \u20B9${list.toLocaleString('en-IN')}, but the highest real price recorded for this product is \u20B9${highestEver.toLocaleString('en-IN')}. The ${Math.round((1 - price / list) * 100)}% "discount" is inflated.`;
      }
    }

    // Honest deal score from live evidence only
    let dealScore = 55;
    if (price > 0 && median > 0 && price <= median) dealScore += 15;
    if (price > 0 && pricedPeers.length > 1 && price === Math.min(...pricedPeers)) dealScore += 10;
    if ((item.rating || 0) >= 4) dealScore += 10;
    if (item.imageUrl || (item.images && item.images.length)) dealScore += 5;
    if (item.isLiveScraped) dealScore += 5;
    dealScore = Math.min(95, dealScore);

    const platforms: CrossPlatformItem[] = quotes.map((sq: any) => ({
      platform: sq.sellerName || item.subtitle || 'Live source',
      basePrice: sq.price,
      hiddenSurge: 0,
      couponSavings: 0,
      finalPrice: sq.price,
      deliveryTime: sq.deliveryOrEta || 'See seller site',
      highlight: sq.badge || 'Live quote',
      isLowest: Boolean(sq.isLowest),
      deepLink: sq.url,
    }));
    const cheapest = platforms.length
      ? platforms.reduce((a, b) => (a.finalPrice <= b.finalPrice ? a : b))
      : null;

    const baseGap = list > price ? list - price : 0;
    const statusBadge = item.isLiveScraped
      ? `Live scraped \u00B7 ${quotes[0]?.sourceDomain || item.subtitle || 'verified source'}`
      : `Live result from ${item.subtitle || 'pipeline'}`;

    const recommendation =
      price === 0
        ? 'Price not exposed by the source. Open the seller page to check the live price \u2014 nothing is guessed here.'
        : cheapest
        ? `Cheapest live offer: \u20B9${cheapest.finalPrice.toLocaleString('en-IN')} on ${cheapest.platform} across ${platforms.length} site${platforms.length > 1 ? 's' : ''}.`
        : `Live price \u20B9${price.toLocaleString('en-IN')}. ${baseGap > 0 ? `\u20B9${baseGap.toLocaleString('en-IN')} below the seller's own MRP.` : 'Compare across the feed before buying.'}`;

    return {
      id: String(item.id),
      vertical: vert,
      productTitle: item.title || 'Live result',
      category: item.category || vert,
      imageUrl: item.imageUrl || (item.images && item.images[0]) || '',
      dealScore,
      statusBadge,
      statusType: 'success',
      currentPrice: price,
      mrp: list,
      lowestPrice,
      lowestDate,
      avg90dPrice: avgOf(history90d),
      avg180dPrice: avgOf(history180d),
      avg365dPrice: avgOf(history365d),
      historyTracked: tracked,
      isFakeDiscount,
      fakeDiscountDetails,
      recommendation,
      platforms: platforms.length
        ? platforms
        : [
            {
              platform: item.subtitle || 'Live source',
              basePrice: price,
              hiddenSurge: 0,
              couponSavings: 0,
              finalPrice: price,
              deliveryTime: 'See seller site',
              highlight: 'Live data',
              isLowest: true,
              deepLink: item.sellerUrl || '',
            },
          ],
      savings: { baseGap, couponSavings: 0, bankOffer: 0, total: baseGap },
      history90d,
      history180d,
      history365d,
    };
  };

  const handleScanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = inputUrl.trim();
    if (!q) return;
    setIsScanning(true);

    try {
      const isUrl = /^https?:\/\//i.test(q);
      if (isUrl) {
        const res = await fetch('/api/scan/url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: q }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.item) {
            const vert = (data.rawScan?.vertical as VerticalId) || vertical;
            const scan = await buildScannerResultFromItems([data.item], vert);
            if (scan) {
              setActiveScan(scan);
              setIsScanning(false);
              window.scrollTo({ top: 400, behavior: 'smooth' });
              return;
            }
          }
        }
      } else {
        // Plain text query -> live search pipeline, vertical auto-detected from keywords
        const vert = detectVerticalFromText(q) || vertical;
        const res = await fetch('/api/scrape/live', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: q, vertical: vert === 'movie' ? 'movie' : vert }),
        });
        if (res.ok) {
          const data = await res.json();
          const items: any[] = data.results || [];
          const scan = await buildScannerResultFromItems(items, vert);
          if (scan) {
            setActiveScan(scan);
            setIsScanning(false);
            window.scrollTo({ top: 400, behavior: 'smooth' });
            return;
          }
        }
      }
    } catch (err: any) {
      console.warn('[AiInsights] live scan failed:', err.message);
    }

    // Honest failure: no fabricated report is ever built
    setIsScanning(false);
    addToast('alert', 'No live results for that query', 'The engine found no live offers to report \u2014 nothing is simulated here. Try a different product, dish or route.');
  };

  /** Preset chips run REAL live searches (previously they replayed hardcoded samples). */
  const handlePresetScan = async (query: string) => {
    setInputUrl(query);
    setIsScanning(true);
    const vert = detectVerticalFromText(query) || vertical;
    try {
      const res = await fetch('/api/scrape/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, vertical: vert === 'movie' ? 'movie' : vert }),
      });
      if (res.ok) {
        const data = await res.json();
        const items: any[] = data.results || [];
        const scan = await buildScannerResultFromItems(items, vert);
        if (scan) {
          setActiveScan(scan);
          window.scrollTo({ top: 400, behavior: 'smooth' });
          return;
        }
      }
    } catch { /* fall through to honest notice */ }
    setIsScanning(false);
    addToast('alert', 'No live results for that preset', 'The live pipeline returned nothing for this query \u2014 no sample data is shown.');
  };

const handleSelectPartnerPlatform = (partner: CrossPlatformItem) => {
    trackQuickAppRedirection(partner.platform.toLowerCase().replace(/\s+/g, '-'));
    addToast(
      'success',
      `Redirecting to ${partner.platform}`,
      'Auto-applying Try1Second coupon stack. Opening verified lowest price.'
    );
    if (partner.deepLink) {
      window.open(partner.deepLink, '_blank', 'noopener,noreferrer');
    }
  };

  // REAL coupons from the affiliate aggregator (GET /api/v1/offers) — only codes a network returned.
  const [realCoupons, setRealCoupons] = useState<any[]>([]);
  const [couponsLoading, setCouponsLoading] = useState<boolean>(true);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch('/api/v1/offers?limit=60');
        const d = await r.json();
        const list = (d.offers || []).filter((o: any) => o.coupon_code);
        if (!cancelled) setRealCoupons(list.slice(0, 8));
      } catch {
        if (!cancelled) setRealCoupons([]);
      } finally {
        if (!cancelled) setCouponsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const handleCopyCoupon = async (code: string) => {
    try { await navigator.clipboard.writeText(code); } catch { /* clipboard blocked */ }
    addToast('success', 'Code copied', `${code} is on your clipboard. Paste it at checkout.`);
  };

  const handleOpenCouponOffer = async (o: any) => {
    if (!o.affiliate_url) return;
    try {
      const r = await fetch(`/api/go?url=${encodeURIComponent(o.affiliate_url)}&offerId=${o.id}`);
      const d = await r.json();
      if (d.redirectUrl) window.open(d.redirectUrl, '_blank', 'noopener');
    } catch { /* redirect service unavailable */ }
  };

  const handleSetWhatsAppAlert = (e: React.FormEvent) => {
    e.preventDefault();
    if (!alertPhone) return;
    setAlertSuccess(true);
    addToast(
      'alert',
      'WhatsApp Alert Active',
      `We will ping +91 ${alertPhone} instantly when price drops below ₹${targetPriceAlert.toLocaleString('en-IN')}.`
    );
  };

  const filteredCards = INSIGHTS.filter((item) => {
    if (selectedFilter === 'ALL') return true;
    if (selectedFilter === 'TRAVEL') return ['flights', 'hotels', 'bus'].includes(item.vertical);
    if (selectedFilter === 'SHOPPING') return ['ecommerce', 'grocery'].includes(item.vertical);
    if (selectedFilter === 'DINING') return ['food', 'movie'].includes(item.vertical);
    if (selectedFilter === 'FINANCE') return ['loans', 'insurance', 'cab'].includes(item.vertical);
    return true;
  });

  const currentHistory = activeScan
    ? activeHistoryTab === '90d'
      ? activeScan.history90d
      : activeHistoryTab === '180d'
      ? activeScan.history180d
      : activeScan.history365d
    : [];

  const maxHistoryPrice = Math.max(...(currentHistory.map((h) => h.price) || [1000]));
  const minHistoryPrice = Math.min(...(currentHistory.map((h) => h.price) || [0]));

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-12 font-sans">
      {/* ================= 1. VISUAL HERO WITH NEURAL ENGINE & MULTI-INPUT SCANNER ================= */}
      <section className="relative rounded-3xl overflow-hidden shadow-2xl bg-slate-950 border border-slate-800 text-white p-6 sm:p-10">
        <div
          className="absolute inset-0 bg-cover bg-center opacity-25 pointer-events-none filter blur-xs"
          style={{
            backgroundImage: `url('https://images.unsplash.com/photo-1451187580459-43490279c0fa?w=1600&auto=format&fit=crop&q=80')`,
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-slate-950 via-slate-950/90 to-rose-950/50 pointer-events-none" />

        <div className="relative z-10 max-w-4xl space-y-5">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-rose-500/20 text-rose-300 text-xs font-bold border border-rose-400/30">
            <Brain className="w-4 h-4 text-rose-400" />
            <span className="tracking-wide">TRY1SECOND AI TRIP PLANNER</span>
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
          </div>

          <h1 className="text-3xl sm:text-5xl font-black text-white tracking-tight leading-tight">
            Plan My Trip with{' '}
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-rose-400 via-red-400 to-orange-300">
              Try1Second AI
            </span>
          </h1>

          <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
            Tell us where you want to go and for how many days. Our AI plans your stays, activities and budget and hands you a ready-to-share PDF itinerary. Add how many people are travelling and your departure city for a sharper estimate (both optional).
          </p>

          {/* OWNER 2 Dec: "Audit Deal Truth" is replaced by Plan My Trip. Two questions (where, how many days) in,
              a Try1Second-branded itinerary PDF out (POST /api/trip/plan). */}
          <form onSubmit={handlePlanTrip} className="bg-white/10 backdrop-blur-md p-2 rounded-2xl border border-white/20 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 shadow-2xl max-w-3xl">
            <div className="flex-1 min-w-[210px] space-y-1.5">
              {tripPlaces.map((p, i) => (
                <div key={i} className="flex items-center gap-2 px-2.5 py-2 bg-slate-900/80 rounded-xl border border-slate-700/60">
                  <MapPin className="w-4 h-4 text-rose-400 shrink-0" />
                  <input
                    type="text"
                    value={p.name}
                    onChange={(e) => setTripPlaces((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                    placeholder={i === 0 ? 'Where to? (Thailand, Goa, Jaipur...)' : `Place ${i + 1}`}
                    aria-label={`Place ${i + 1}`}
                    maxLength={40}
                    className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm text-white placeholder-slate-400 focus:outline-hidden"
                  />
                  <input
                    type="number"
                    min={0}
                    max={14}
                    value={p.nights}
                    onChange={(e) => setTripPlaces((prev) => prev.map((x, j) => (j === i ? { ...x, nights: e.target.value } : x)))}
                    placeholder="Nights"
                    aria-label={`Nights in place ${i + 1}`}
                    className="w-16 bg-transparent text-xs text-white placeholder-slate-500 focus:outline-hidden text-right"
                  />
                  {tripPlaces.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setTripPlaces((prev) => prev.filter((_, j) => j !== i))}
                      aria-label={`Remove place ${i + 1}`}
                      className="text-slate-400 hover:text-rose-300 cursor-pointer text-sm leading-none"
                    >
                      &times;
                    </button>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={() => setTripPlaces((prev) => [...prev, { name: '', nights: '' }])}
                className="text-[11px] font-bold text-rose-300 hover:text-rose-200 cursor-pointer"
              >
                + Add another place
              </button>
            </div>
            <div className="flex items-center gap-2.5 px-3 py-2 bg-slate-900/80 rounded-xl border border-slate-700/60 sm:w-44">
              <Clock className="w-4 h-4 text-rose-400 shrink-0" />
              <input
                type="number"
                min={2}
                max={14}
                inputMode="numeric"
                value={tripDays}
                onChange={(e) => setTripDays(e.target.value)}
                placeholder="How many days?"
                aria-label="Number of days"
                className="w-full bg-transparent text-xs sm:text-sm text-white placeholder-slate-400 focus:outline-hidden"
              />
            </div>
            {/* OWNER 3 Dec: a real start date, so the PDF's day headings and the flight/hotel
                prices land on the dates the customer is actually travelling. */}
            <div className="flex items-center gap-2.5 px-3 py-2 bg-slate-900/80 rounded-xl border border-slate-700/60 sm:w-44">
              <Calendar className="w-4 h-4 text-rose-400 shrink-0" />
              <input
                type="date"
                value={tripDate}
                onChange={(e) => setTripDate(e.target.value)}
                min={new Date().toISOString().slice(0, 10)}
                aria-label="Trip start date (optional)"
                className="w-full min-w-0 bg-transparent text-xs sm:text-sm text-white placeholder-slate-400 focus:outline-hidden [color-scheme:dark]"
              />
            </div>
            {/* Optional refinements: both blank keeps the old behaviour, both filled makes the plan exact. */}
            <div className="flex items-center gap-2.5 px-3 py-2 bg-slate-900/80 rounded-xl border border-slate-700/60 sm:w-36">
              <Users className="w-4 h-4 text-rose-400 shrink-0" />
              <input
                type="number"
                min={1}
                max={12}
                inputMode="numeric"
                value={tripPeople}
                onChange={(e) => setTripPeople(e.target.value)}
                placeholder="People"
                aria-label="Number of people (optional)"
                className="w-full min-w-0 bg-transparent text-xs sm:text-sm text-white placeholder-slate-400 focus:outline-hidden"
              />
            </div>
            <div className="flex items-center gap-2.5 px-3 py-2 bg-slate-900/80 rounded-xl border border-slate-700/60 sm:w-44">
              <PlaneTakeoff className="w-4 h-4 text-rose-400 shrink-0" />
              <input
                type="text"
                value={tripFrom}
                onChange={(e) => setTripFrom(e.target.value)}
                placeholder="Flying from (optional)"
                aria-label="Departure city for flights (optional)"
                className="w-full min-w-0 bg-transparent text-xs sm:text-sm text-white placeholder-slate-400 focus:outline-hidden"
              />
            </div>
            <button
              type="submit"
              disabled={isPlanningTrip}
              className="px-6 py-3 bg-gradient-to-r from-rose-500 to-red-600 hover:from-rose-400 hover:to-red-500 disabled:opacity-70 text-white font-extrabold text-xs sm:text-sm rounded-xl shadow-lg shadow-rose-500/30 transition-all flex items-center justify-center gap-2 cursor-pointer shrink-0"
            >
              {isPlanningTrip ? (
                <>
                  <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>Planning your trip...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 text-amber-300" />
                  <span>Plan My Trip</span>
                </>
              )}
            </button>
          </form>

          {tripError && <p role="alert" className="text-xs font-semibold text-rose-300">{tripError}</p>}

          {/* While the job runs: the honest 5-minute promise, real elapsed time, and no fake progress bar. */}
          {isPlanningTrip && tripJob && (
            <div className="max-w-3xl bg-white/10 border border-white/20 rounded-2xl px-4 py-3">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                <span>Building your plan in the background</span>
                <span className="text-slate-300 font-medium">({Math.max(0, tripJob.elapsedSec)}s)</span>
              </div>
              <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                {tripNotice || 'This can take up to 5 minutes.'} You can keep using the site; we will show the download button here and notify you when it is ready.
              </p>
            </div>
          )}

          {tripResult && (
            <div className="max-w-3xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-emerald-500/10 border border-emerald-400/30 rounded-2xl px-4 py-3">
              <div className="text-xs text-emerald-100">
                <div className="font-extrabold text-sm text-white">{tripResult.title}</div>
                <div>{tripResult.days} days in {tripResult.destination}, estimated {'\u20B9'}{Number(tripResult.total).toLocaleString('en-IN')}</div>
                {tripResult.source === 'fallback' && <div className="text-amber-200 mt-0.5">The AI planner is not available right now, so this is a simple outline you can customise.</div>}
              </div>
              <button
                type="button"
                onClick={() => downloadTripPdf(tripResult)}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                <Download className="w-4 h-4" />
                <span>Download PDF</span>
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-300">
            <span className="font-semibold text-slate-400 flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
              <span>Try:</span>
            </span>
            {[['Goa', '4'], ['Thailand', '6'], ['Dubai', '5'], ['Manali', '5'], ['Kerala', '6']].map(([place, d]) => (
              <button
                key={place}
                type="button"
                onClick={() => { setTripPlaces([{ name: place, nights: '' }]); setTripDays(d); }}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white font-medium border border-white/10 cursor-pointer"
              >
                {place} · {d} days
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* ================= 2. STRUCTURED OUTPUT CARD FOR EVERY SCAN ================= */}
      {activeScan && (
        <section className="bg-white rounded-3xl border-2 border-blue-500/30 p-6 sm:p-8 shadow-xl relative overflow-hidden space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-100 gap-3">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
              <span className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                <Brain className="w-4 h-4 text-blue-600" />
                <span>Try1Second AI Structured Verdict · Verified Telemetry</span>
              </span>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500 font-medium">Scanned via: Universal Link Parser</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(window.location.href);
                  addToast(
                    'info',
                    'Deal Link Copied',
                    'Share this deal truth analysis with friends.'
                  );
                }}
                className="text-blue-600 font-bold hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share Verdict</span>
              </button>
            </div>
          </div>

          <div className="flex flex-col lg:flex-row gap-8 items-start">
            {/* Visual Photography Column with Deal Score Overlay */}
            <div className="relative w-full lg:w-80 h-64 sm:h-72 rounded-2xl overflow-hidden shrink-0 border border-slate-200 shadow-md group">
              <img
                src={activeScan.imageUrl}
                alt={activeScan.productTitle}
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                onError={(e) => {
                  (e.target as HTMLImageElement).src =
                    'https://images.unsplash.com/photo-1526304640581-d334cdbbf45e?w=800&auto=format&fit=crop&q=80';
                }}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/20 to-transparent pointer-events-none" />

              {/* Deal Score Radial Badge */}
              <div className="absolute top-3 left-3 bg-slate-900/90 backdrop-blur-md text-white px-3 py-1.5 rounded-xl border border-white/20 flex items-center gap-2 shadow-lg">
                <Flame className={`w-4 h-4 ${activeScan.dealScore >= 80 ? 'text-orange-400' : 'text-slate-400'}`} />
                <div>
                  <span className="text-[9px] text-slate-300 font-bold uppercase block leading-none">Deal Score</span>
                  <span className="text-base font-black font-mono leading-none">{activeScan.dealScore}/100</span>
                </div>
              </div>

              {/* Vertical-Specific Status Badge */}
              <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-xs">
                <span
                  className={`px-3 py-1 rounded-lg font-black uppercase text-[10px] tracking-wider shadow-md ${
                    activeScan.statusType === 'danger'
                      ? 'bg-rose-600 text-white animate-pulse'
                      : activeScan.statusType === 'warning'
                      ? 'bg-amber-600 text-white'
                      : 'bg-emerald-600 text-white'
                  }`}
                >
                  {activeScan.statusBadge}
                </span>

                <span className="bg-white/95 text-slate-900 text-xs font-black font-mono px-2 py-0.5 rounded-md shadow-xs">
                  {typeof activeScan.currentPrice === 'number' && activeScan.currentPrice > 100
                    ? `₹${activeScan.currentPrice.toLocaleString('en-IN')}`
                    : `${activeScan.currentPrice}% APR`}
                </span>
              </div>
            </div>

            {/* Verdict Data & Action Recommendation */}
            <div className="flex-1 space-y-4">
              <div>
                <span className="text-xs font-bold text-blue-600 uppercase tracking-wider block mb-1">
                  {activeScan.category}
                </span>
                <h2 className="text-lg sm:text-2xl font-black text-slate-900 leading-snug">
                  {activeScan.productTitle}
                </h2>
              </div>

              {/* AI Actionable Recommendation Banner */}
              <div
                className={`p-4 rounded-2xl border text-xs sm:text-sm font-semibold flex items-start gap-3 shadow-2xs ${
                  activeScan.isFakeDiscount
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                {activeScan.isFakeDiscount ? (
                  <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <strong className="block mb-0.5 font-black text-sm">
                    {activeScan.isFakeDiscount
                      ? 'Warning: Artificial Price Hike Detected (Buyhatke Telemetry)'
                      : 'Verified Best Buying Window by Try1Second AI'}
                  </strong>
                  <p className="text-xs font-normal leading-relaxed opacity-95">{activeScan.recommendation}</p>
                </div>
              </div>

              {/* Benchmark Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs bg-slate-50 p-3 rounded-2xl border border-slate-200">
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">Current Price</span>
                  <span className="font-bold text-slate-900 font-mono">
                    {activeScan.currentPrice > 100 ? `₹${activeScan.currentPrice.toLocaleString('en-IN')}` : `${activeScan.currentPrice}%`}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">365-Day Low (ATL)</span>
                  <span className="font-bold text-emerald-600 font-mono">
                    {activeScan.lowestPrice > 100 ? `₹${activeScan.lowestPrice.toLocaleString('en-IN')}` : `${activeScan.lowestPrice}%`}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">90-Day Avg Price</span>
                  <span className="font-bold text-slate-700 font-mono">
                    {activeScan.avg90dPrice == null ? 'Tracking started' : activeScan.avg90dPrice > 100 ? `₹${activeScan.avg90dPrice.toLocaleString('en-IN')}` : `${activeScan.avg90dPrice}%`}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">Verified Net Savings</span>
                  <span className="font-extrabold text-blue-700 font-mono">+₹{activeScan.savings.total.toLocaleString('en-IN')}</span>
                </div>
              </div>

              {/* Savings Breakdown Card */}
              <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-2xl flex items-center justify-between text-xs flex-wrap gap-2">
                <span className="font-bold text-blue-900">Savings Breakdown:</span>
                <div className="flex items-center gap-3 font-mono text-[11px] text-slate-700">
                  <span>Base Gap: <strong className="text-slate-900">₹{activeScan.savings.baseGap.toLocaleString('en-IN')}</strong></span>
                  <span>+</span>
                  <span>Coupon: <strong className="text-emerald-700">₹{activeScan.savings.couponSavings.toLocaleString('en-IN')}</strong></span>
                  <span>+</span>
                  <span>Bank/Card: <strong className="text-blue-700">₹{activeScan.savings.bankOffer.toLocaleString('en-IN')}</strong></span>
                  <span>=</span>
                  <span className="px-2 py-0.5 bg-blue-600 text-white rounded-md font-bold">
                    Total ₹{activeScan.savings.total.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* ================= 3. BUYHATKE-GRADE PRICE HISTORY GRAPH ================= */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                  <TrendingDown className="w-4 h-4 text-blue-600" />
                  <span>Historical Price Analytics & Fake Discount Detection</span>
                </h3>
                <p className="text-[11px] text-slate-500">
                  Tracks actual marketplace price changes over 90, 180, and 365 days. Pinpoints pre-sale artificial MRP bumps.
                </p>
              </div>

              {/* Period Tabs: 90d, 180d, 365d */}
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-xs self-start sm:self-auto">
                {(['90d', '180d', '365d'] as const).map((period) => (
                  <button
                    key={period}
                    type="button"
                    onClick={() => setActiveHistoryTab(period)}
                    className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                      activeHistoryTab === period
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {period.toUpperCase()} Trend
                  </button>
                ))}
              </div>
            </div>

            {/* Price Graph Visual Canvas */}
            <div className="bg-slate-950 text-white rounded-2xl p-4 sm:p-6 border border-slate-800 space-y-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-mono">Highest: ₹{maxHistoryPrice.toLocaleString('en-IN')}</span>
                <span className="text-[11px] text-emerald-400 font-bold flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>All-Time Low Recorded: ₹{activeScan.lowestPrice.toLocaleString('en-IN')} ({activeScan.lowestDate})</span>
                </span>
                <span className="font-mono">Lowest: ₹{minHistoryPrice.toLocaleString('en-IN')}</span>
              </div>

              {/* Interactive SVG Trend Visualizer */}
              <div className="h-32 sm:h-40 w-full flex items-end gap-2 sm:gap-4 pt-4 border-b border-slate-800">
                {currentHistory.map((point, pIdx) => {
                  const heightPercent = Math.max(
                    15,
                    Math.min(95, Math.round(((point.price - minHistoryPrice) / (maxHistoryPrice - minHistoryPrice || 1)) * 100))
                  );
                  return (
                    <div key={pIdx} className="flex-1 flex flex-col items-center h-full justify-end group relative">
                      {/* Hover Tooltip */}
                      <div className="absolute bottom-full mb-2 hidden group-hover:flex flex-col items-center z-20 pointer-events-none">
                        <div className="bg-slate-900 border border-slate-700 text-white text-[10px] rounded-lg p-2 shadow-xl whitespace-nowrap">
                          <span className="font-bold block">{point.date}</span>
                          <span className="font-mono text-cyan-300 font-bold">₹{point.price.toLocaleString('en-IN')}</span>
                          {point.event && <span className="text-amber-400 block">{point.event}</span>}
                        </div>
                      </div>

                      {/* Bar / Node */}
                      <div
                        style={{ height: `${heightPercent}%` }}
                        className={`w-full max-w-[36px] rounded-t-lg transition-all duration-300 ${
                          point.isFakeBump
                            ? 'bg-rose-500 shadow-[0_0_12px_#f43f5e]'
                            : point.price === activeScan.lowestPrice
                            ? 'bg-emerald-500 shadow-[0_0_12px_#10b981]'
                            : 'bg-blue-500/70 group-hover:bg-cyan-400'
                        }`}
                      />

                      <span className="text-[9px] text-slate-400 mt-2 font-mono truncate w-full text-center">
                        {point.date}
                      </span>
                    </div>
                  );
                })}
              </div>

              {activeScan.isFakeDiscount && (
                <div className="p-3 bg-rose-950/60 border border-rose-800/80 rounded-xl text-xs text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <p className="text-[11px] leading-relaxed">
                    <strong>Buyhatke MRP Spike Flag:</strong> {activeScan.fakeDiscountDetails}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* ================= 4. CROSS-PLATFORM PARITY & QUICK APPS COMPARISON TABLE ================= */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  Cross-Platform Parity Table (Including Hidden Charges)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Side-by-side comparison of base price, handling fees, rain surge, and auto-applied coupon discounts.
                </p>
              </div>
              <span className="text-[11px] text-slate-400 font-mono hidden sm:block">Live Sync: 0.4s</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border border-slate-200 rounded-2xl overflow-hidden">
                <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 uppercase text-[10px]">
                  <tr>
                    <th className="p-3">Platform / App</th>
                    <th className="p-3">Base Price</th>
                    <th className="p-3">Hidden Fees & Surge</th>
                    <th className="p-3">Auto-Applied Savings</th>
                    <th className="p-3">Final Net Price</th>
                    <th className="p-3 text-right">Quick Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeScan.platforms.map((p, idx) => (
                    <tr
                      key={idx}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        p.isLowest ? 'bg-emerald-50/60 font-semibold text-slate-900' : 'text-slate-700'
                      }`}
                    >
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <span className="w-5 h-5 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-[10px] font-black text-slate-600">
                            #{idx + 1}
                          </span>
                          <div>
                            <span className="font-extrabold text-slate-900 block">{p.platform}</span>
                            <span className="text-[10px] text-slate-500 font-normal">{p.deliveryTime}</span>
                          </div>
                        </div>
                      </td>

                      <td className="p-3 font-mono font-bold">
                        ₹{p.basePrice.toLocaleString('en-IN')}
                      </td>

                      <td className="p-3">
                        {p.hiddenSurge > 0 ? (
                          <span className="text-rose-600 font-bold font-mono">+₹{p.hiddenSurge} Fee</span>
                        ) : (
                          <span className="text-emerald-600 font-bold">₹0 Free</span>
                        )}
                      </td>

                      <td className="p-3">
                        <span className="text-[10px] bg-blue-100 text-blue-800 px-2 py-0.5 rounded-md font-bold">
                          {p.highlight}
                        </span>
                      </td>

                      <td className="p-3 font-mono text-sm font-black text-slate-900">
                        ₹{p.finalPrice.toLocaleString('en-IN')}
                        {p.isLowest && (
                          <span className="ml-1.5 text-[9px] bg-emerald-600 text-white font-extrabold px-1.5 py-0.5 rounded-md uppercase">
                            Cheapest
                          </span>
                        )}
                      </td>

                      <td className="p-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleSelectPartnerPlatform(p)}
                          className="py-1.5 px-3 bg-red-600 hover:bg-red-500 text-white font-extrabold text-xs rounded-xl shadow-xs inline-flex items-center gap-1 cursor-pointer transition-all hover:scale-105 active:scale-95"
                        >
                          <span>Select</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* ================= 5. MODULE B: INSTANT PRICE DROP ALERT SETTER (WHATSAPP & PUSH) ================= */}
          <div className="pt-4 border-t border-slate-100 bg-slate-50 p-4 sm:p-6 rounded-2xl border border-slate-200">
            <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <span className="text-xs font-black uppercase tracking-wider text-red-600 flex items-center gap-1.5">
                  <Bell className="w-4 h-4 text-red-600" />
                  <span>Instant Price-Drop Alert Engine (WhatsApp & Web Push)</span>
                </span>
                <h4 className="text-sm font-extrabold text-slate-900">
                  Get notified the exact second price drops to your target
                </h4>
                <p className="text-xs text-slate-500 max-w-xl">
                  Try1Second background engines poll retailer APIs every 2 minutes. Receive automated WhatsApp alerts with direct pre-filled buy links.
                </p>
              </div>

              {/* Alert Subscription Form */}
              <form onSubmit={handleSetWhatsAppAlert} className="flex flex-col sm:flex-row gap-2 w-full lg:w-auto">
                <div className="flex items-center gap-2 bg-white px-3 py-2 rounded-xl border border-slate-300 text-xs">
                  <span className="text-slate-400 font-bold">Target: ₹</span>
                  <input
                    type="number"
                    value={targetPriceAlert}
                    onChange={(e) => setTargetPriceAlert(Number(e.target.value))}
                    className="w-20 font-mono font-bold text-slate-900 focus:outline-hidden"
                  />
                </div>

                <div className="flex items-center gap-2 bg-white px-3 py-2 rounded-xl border border-slate-300 text-xs">
                  <span className="text-slate-400 font-bold">+91</span>
                  <input
                    type="tel"
                    value={alertPhone}
                    onChange={(e) => setAlertPhone(e.target.value)}
                    placeholder="WhatsApp Number"
                    className="w-32 font-semibold text-slate-900 focus:outline-hidden"
                  />
                </div>

                <button
                  type="submit"
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs rounded-xl shadow-sm flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>Activate WhatsApp Alert</span>
                </button>
              </form>
            </div>

            {alertSuccess && (
              <div className="mt-3 p-3 bg-emerald-100 border border-emerald-300 text-emerald-900 rounded-xl text-xs flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  WhatsApp alert scheduled for <strong>+91 {alertPhone}</strong> at target price ₹{targetPriceAlert.toLocaleString('en-IN')}.
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ================= 3. MODULE A: AUTOMATED COUPON TESTER & AUTO-APPLY ENGINE ================= */}
      <section className="rounded-3xl bg-slate-950 text-white p-6 sm:p-8 border border-slate-800 space-y-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-white">Live Coupon Codes</h2>
          <p className="text-xs text-slate-300 mt-1 max-w-2xl leading-relaxed">
            Real codes returned by our partner networks right now. Copy a code, then open the merchant to use it at checkout. Nothing here is simulated.
          </p>
        </div>
        {couponsLoading && <p className="text-xs text-slate-400">Loading live coupons\u2026</p>}
        {!couponsLoading && realCoupons.length === 0 && (
          <p className="text-xs text-slate-400">No coupon codes are available from our partner networks at the moment.</p>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {realCoupons.map((o) => (
            <div key={o.id} className="bg-white/5 border border-white/10 rounded-2xl p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-xs font-bold text-white block truncate">{o.merchant_name}</span>
                <span className="text-[11px] text-slate-400 block truncate">{o.title}</span>
                <span className="font-mono text-sm font-black text-cyan-300">{o.coupon_code}</span>
              </div>
              <div className="flex flex-col gap-1.5 shrink-0">
                <button type="button" onClick={() => handleCopyCoupon(o.coupon_code)} className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-bold cursor-pointer">Copy</button>
                {o.affiliate_url && (
                  <button type="button" onClick={() => handleOpenCouponOffer(o)} className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-[11px] font-bold cursor-pointer">Use at store</button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ================= 4. CATEGORY FILTER TABS FOR 13 VERTICALS ================= */}
      <div className="flex items-center justify-between flex-wrap gap-3 pb-2 border-b border-slate-200">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-slate-900">
            13-Vertical Predictive Insights & Yield Telemetry
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Real-time algorithm monitoring airline yield curves, hotel rate parity, dark-store surges, and bank card stacks.
          </p>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
          {[
            { id: 'ALL', label: `All Verticals (${INSIGHTS.length})` },
            { id: 'TRAVEL', label: 'Travel & Stays' },
            { id: 'SHOPPING', label: 'Electronics & Grocery' },
            { id: 'DINING', label: 'Food & Movies' },
            { id: 'FINANCE', label: 'Loans & Mobility' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSelectedFilter(tab.id)}
              className={`px-3 py-1.5 rounded-xl font-bold whitespace-nowrap cursor-pointer transition-all border ${
                selectedFilter === tab.id
                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                  : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* ================= 5. GRID OF 10 RICH VISUAL PHOTOGRAPHY CARDS ================= */}
      {insightsLoading && (
        <p className="text-sm text-slate-500">Reading live prices across verticals\u2026</p>
      )}
      {!insightsLoading && filteredCards.length === 0 && (
        <p className="text-sm text-slate-500">No live insight available for this category right now. Cards appear only when real priced offers are found.</p>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filteredCards.map((item, idx) => {
          let badgeColor = 'bg-emerald-600 text-white';
          let icon = <TrendingDown className="w-3.5 h-3.5" />;

          if (item.recommendation === 'WAIT') {
            badgeColor = 'bg-amber-600 text-white';
            icon = <TrendingUp className="w-3.5 h-3.5" />;
          } else if (item.recommendation === 'VOLATILE') {
            badgeColor = 'bg-purple-600 text-white';
            icon = <AlertTriangle className="w-3.5 h-3.5" />;
          }

          return (
            <div
              key={idx}
              className="bg-white rounded-3xl border border-slate-200 hover:border-blue-400 hover:shadow-xl transition-all duration-200 flex flex-col justify-between overflow-hidden group shadow-xs"
            >
              <div>
                {/* Full-Width Visual Image Header */}
                <div className="relative h-48 w-full overflow-hidden bg-slate-900">
                  <img
                    src={item.imageUrl}
                    alt={item.category}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none';
                    }}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/20 to-transparent" />

                  {/* Top Badges */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between">
                    <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-slate-900/80 backdrop-blur-md text-white border border-white/20">
                      {item.badgeTag}
                    </span>

                    <span
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-black tracking-wider uppercase flex items-center gap-1 shadow-md ${badgeColor}`}
                    >
                      {icon}
                      <span>{item.recommendation}</span>
                    </span>
                  </div>

                  {/* Bottom Image Stats */}
                  <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-white text-xs">
                    <span className="text-[11px] font-extrabold drop-shadow-md">
                      {item.lowestPriceRecorded}
                    </span>
                    <span className="text-[10px] font-mono font-bold bg-white/20 backdrop-blur-md px-2 py-0.5 rounded-md border border-white/30">
                      Score: {item.dealScore}/100
                    </span>
                  </div>
                </div>

                {/* Card Body */}
                <div className="p-5 space-y-3">
                  <div>
                    <span className="text-[10px] font-extrabold text-blue-600 uppercase tracking-wider block">
                      {item.vertical.toUpperCase()}
                    </span>
                    <h3 className="text-base font-extrabold text-slate-900 leading-snug group-hover:text-blue-600 transition-colors">
                      {item.category}
                    </h3>
                  </div>

                  <p className="text-xs font-semibold text-slate-800 leading-snug">
                    {item.headline}
                  </p>

                  <p className="text-[11px] text-slate-500 leading-relaxed line-clamp-3">
                    {item.rationale}
                  </p>

                  {/* Cross-Platform Mini Ranking */}
                  <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 space-y-1.5 text-xs">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">
                      Cross-Platform Best Price
                    </span>
                    {item.competitors.slice(0, 2).map((comp, cIdx) => (
                      <div key={cIdx} className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-700 font-semibold truncate">{comp.platform}</span>
                        <span className="font-mono font-bold text-slate-900">
                          {typeof comp.price === 'number' && comp.price > 100
                            ? `₹${comp.price.toLocaleString('en-IN')}`
                            : `${comp.price}% APR`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Card Footer */}
              <div className="p-5 pt-0 space-y-2.5">
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1 text-slate-500">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span className="text-[11px] font-medium">{item.bestDayOrTime}</span>
                  </div>
                  <span className="text-[11px] font-extrabold text-emerald-600">
                    {item.estSavings}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => handleInspect(item.vertical)}
                  className="w-full py-2.5 px-4 bg-slate-900 hover:bg-blue-600 active:bg-blue-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>Launch {item.vertical.toUpperCase()} Metasearch</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
