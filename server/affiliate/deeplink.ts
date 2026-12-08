/**
 * Module 4 — Dynamic Deeplink Interceptor & Generator (owner blueprint).
 *
 * buildSecureDeeplink(): company/vendor-slug -> active affiliate profile ->
 * network-specific tracking URL. Profile resolution order:
 *   1. affiliate_configs table (admin-managed, per company slug / domain)
 *   2. affiliate_links table (per-domain templates captured by the sync workers)
 *   3. Cuelinks settings fallback (configured campaign only)
 *   4. null -> direct destination (no invented parameters, ever)
 *
 * Masking pointer: the frontend NEVER receives affiliate tokens. It gets
 * /api/out?t=<token>, an HMAC-signed, expiring pointer. The redirect endpoint
 * resolves the token server-side, validates the destination (anti open-redirect)
 * and 302s through the tracking link, recording the click for attribution.
 */
import { IATA } from '../common/airportLookup';
import crypto from 'crypto';
import { settings } from '../common/settings';
import { linkinrCampaignFor } from './linkinr';
import { linkinrTrackingUrl, linkinrDeepTrackingUrl } from './linkinr';
import { ekaroTrackingUrl } from './ekaro';
import { log } from '../common/logger';
import { getStore } from '../common/db';
import { gromoLinkFor, gromoClickUrl, isGromoUrl } from './gromo';
import { buildCuelinksDeepLink } from './cuelinksCid';

export interface SecureDeeplinkResult {
  trackingUrl: string;      // network tracking URL, or the raw destination when no network matches
  network: string | null;   // null = direct
  matchedProfile: 'affiliate_configs' | 'gromo_advisor' | 'affiliate_links' | 'amazon_associates' | 'env_template' | 'cuelinks_fallback' | 'cuelinks_approved' | 'cuelinks_applied' | 'linkinr' | 'ekaro_converter' | 'adsense_only' | 'already_tracked' | 'direct';
}

const AFFILIATE_TTL_SEC = 24 * 60 * 60; // pointers live one day

function secret(): string {
  // Prefer a dedicated secret; derive a stable fallback so production works
  // without new env vars (rotation means setting AFFILIATE_SECRET).
  return process.env.AFFILIATE_SECRET || crypto.createHash('sha256')
    .update(`${process.env.DATABASE_URL || process.env.MYSQL_URL || 'try1second'}#affiliate-pointer`).digest('hex');
}

function b64url(s: string): string { return Buffer.from(s, 'utf8').toString('base64url'); }
function unb64url(s: string): string { return Buffer.from(s, 'base64url').toString('utf8'); }

/**
 * OWNER 17 Nov (phone screenshots: Air India opened "SEARCH_DETAILS_UNAVAILABLE / SEARCH_DETAILS_NOT_FOUND" after
 * tapping Book on an Indore -> Mumbai flight).
 *
 * Air India retired the IBE route the old parser deep-linked into: /in/en/ibe/booking.html?origin=.. renders an empty
 * shell that cannot find its search details, on every device. Verified live in a real browser: the same query params
 * on the site root DO prefill the booking widget (From IDR, To BOM, Wed 18 Nov, 1 Adult), and Search then opens the
 * availability page in a new tab. So the root URL is the working entry, and any stored or freshly minted IBE pointer is
 * repaired here - one choke point, so the website, the app and every already-saved offer all land somewhere that works.
 */
const AIR_INDIA_IBE = /^https?:\/\/(www\.)?airindia\.com\/in\/en\/ibe\/booking\.html/i;
export function repairAirlineDeepLink(destination: string): string {
  if (!AIR_INDIA_IBE.test(destination)) return destination;
  try {
    const u = new URL(destination);
    const origin = String(u.searchParams.get('origin') || '').toUpperCase();
    const to = String(u.searchParams.get('destination') || '').toUpperCase();
    const departDate = String(u.searchParams.get('departDate') || '');
    if (/^[A-Z]{3}$/.test(origin) && /^[A-Z]{3}$/.test(to) && /^\d{4}-\d{2}-\d{2}$/.test(departDate)) {
      return `https://www.airindia.com/?origin=${origin}&destination=${to}&departDate=${departDate}&tripType=O&cabinClass=ECONOMY&adults=1`;
    }
  } catch {
    /* fall through to the working entry */
  }
  return 'https://www.airindia.com/';
}

export function createMaskingPointer(destination: string, opts: { offerId?: string; trusted?: boolean; vertical?: string; direct?: boolean } = {}): string {
  const dest = repairAirlineDeepLink(String(destination || '').trim());
  // Never mint a pointer the click endpoint would refuse — a non-HTTP / malformed
  // destination yields '' so cards render without a dead-end link instead of
  // shipping a "Refused:" page to the user (owner bug, 22 Oct).
  try {
    const u = new URL(dest);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!u.hostname || !u.hostname.includes('.')) return '';
  } catch { return ''; }
  // `t: 1` stamps trusted PROVENANCE (coupon/affiliate registry feed or admin partner):
  // click-time validation then permits merchant bridge pages that carry url= params
  // (e.g. a registry merchant whose landing page forwards to the vendor).
  // `v` keeps the VERTICAL on the click. Owner 10 Nov: GroMo must serve credit cards, accounts, insurance and
  // loans - and a finance row's seller can be a host we have never mapped (a new insurer, a new NBFC), so the
  // vertical the user was actually browsing is the reliable signal at click time, not the domain alone.
  const vertical = String(opts.vertical || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 16);
  const payload = b64url(JSON.stringify({ d: dest.slice(0, 2000), o: (opts.offerId || '').slice(0, 64), e: Date.now() + AFFILIATE_TTL_SEC * 1000, ...(opts.trusted ? { t: 1 } : {}), ...(vertical ? { v: vertical } : {}), ...(opts.direct ? { n: 1 } : {}) }));
  const sig = crypto.createHmac('sha256', secret()).update(payload).digest('base64url').slice(0, 32);
  return `/api/out?t=${payload}.${sig}`;
}

export function resolveMaskingPointer(token: string): { destination: string; offerId?: string; trusted?: boolean; vertical?: string; direct?: boolean } | null {
  const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(token || ''));
  if (!m) return null;
  const [payload, sig] = [m[1], m[2]];
  const expect = crypto.createHmac('sha256', secret()).update(payload).digest('base64url').slice(0, 32);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const j = JSON.parse(unb64url(payload));
    if (!j?.d || typeof j.d !== 'string' || Number(j.e) < Date.now()) return null;
    return {
      destination: String(j.d),
      offerId: j.o ? String(j.o) : undefined,
      trusted: j.t === 1,
      vertical: j.v ? String(j.v) : undefined,
      // `n: 1` = a discovery exit (Nearby card): skip our own interstitial and go straight to the partner.
      direct: j.n === 1,
    };
  } catch { return null; }
}

/**
 * GRACE RESOLVE (owner 8 Dec: "smart kart is not working properly, after selecting order its not
 * redirecting to partner site").
 *
 * Pointers live 24 h (`AFFILIATE_TTL_SEC`), but a grocery basket lives far longer: the app keeps it
 * in SharedPreferences and the site in localStorage, labelled "prices as seen when you added them".
 * A cart filled yesterday therefore held dead Order links, and every tap landed on
 * "This link has expired. Please search again" instead of the partner - for the whole basket.
 *
 * This resolves a token whose SIGNATURE is still ours but whose expiry has passed, inside a bounded
 * grace window. It is only ever used to re-mint a click: /api/out re-validates the destination with
 * validateDestination before it redirects, so nothing unverified can ride in on an old token.
 */
export function resolveMaskingPointerGrace(
  token: string,
  graceSec = Number(process.env.T1S_POINTER_GRACE_SEC || 90 * 24 * 60 * 60),
): { destination: string; offerId?: string; trusted?: boolean; vertical?: string; direct?: boolean } | null {
  const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(token || ''));
  if (!m) return null;
  const [payload, sig] = [m[1], m[2]];
  const expect = crypto.createHmac('sha256', secret()).update(payload).digest('base64url').slice(0, 32);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const j = JSON.parse(unb64url(payload));
    if (!j?.d || typeof j.d !== 'string') return null;
    const expiredForMs = Date.now() - Number(j.e || 0);
    if (!(expiredForMs > 0) || expiredForMs > graceSec * 1000) return null;
    return {
      destination: String(j.d),
      offerId: j.o ? String(j.o) : undefined,
      trusted: j.t === 1,
      vertical: j.v ? String(j.v) : undefined,
      direct: j.n === 1,
    };
  } catch { return null; }
}

/** Safe-domain helper shared by profile lookups. */
export function safeDomain(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/**
 * Cuelinks merchant campaigns (public campaign IDs, verified live 15 Oct 2026:
 * linksredirect.com/?cid=...&url=... 302s to the exact destination from any
 * client). The campaign listing is browsable at cuelinks.com/campaigns?query=
 * Extend this map as more merchants are joined in the Cuelinks dashboard.
 * NOTE: MakeMyTrip and Goibibo each have a single campaign today (Hotels-
 * named) — Cuelinks attributes by destination domain, so the cid covers that
 * merchant's flights/hotels deeplinks too. Verified live 15 Oct 2026: cid 3801
 * and 3942 both 302 to the exact destination. When the API key is set, the
 * provider's campaign sync can discover newer per-vertical campaigns.
 */
// OWNER 10 Nov ("cleartrip wagera tho cuelinks pr hai maine link generate kiya ... deeplink pr fix krna"):
// MEASURED against linksredirect.com with the owner's cid 326794 - a merchant is JOINED exactly when the hop
// lands on a tracker host instead of bouncing straight back to the merchant:
//   cleartrip.com -> track.clickonik.com / tjzuh.com (deep paths /flights and /hotels/india/indore-hotels too)
//   nykaa.com     -> tjzuh.com
//   redbus.in, ixigo.com, yatra.com, easemytrip.com, abhibus.com, zingbus.com, agoda.com, expedia.co.in,
//   bigbasket.com, myntra.com, ajio.com, bookmyshow.com, pvrinox.com -> plain 302 to the merchant (NOT joined)
// so only joined merchants are baked in; the rest stay direct until CUELINKS_EXTRA_MERCHANTS adds them.
const CUELINKS_BASE_MERCHANTS = [
  // open (approved on this publisher account, measured via pub_api/v3/campaigns 10 Nov)
  'makemytrip.com', 'goibibo.com', 'shopsy.in', 'cleartrip.com', 'nykaa.com', 'croma.com', 'easemytrip.com',
  // OWNER 17 Nov: DigiHaat (digihaat.in) is our partner through Cuelinks - added here so every DigiHaat exit is
  // wrapped by the linkkit hop and pays on click/conversion, on the website and in the app alike.
  'digihaat.in',
  // applied / pending approval (access_status=pending) - wrapped so the day approval lands the click already pays,
  // and measured safe today: linksredirect passes the exact deep path straight through while unapproved
  'myntra.com', 'ajio.com', 'flipkart.com', 'abhibus.com', 'agoda.com', 'snapdeal.com', 'tatacliq.com',
  // applied-but-not-yet-joined or no campaign yet: still pass-through safe, and it means no code change is ever
  // needed when the owner joins them ("ajio, myntra wagera tho hai cuelinks pr" - owner 10 Nov)
  'redbus.in', 'ixigo.com', 'yatra.com', 'zingbus.com', 'oyorooms.com', 'expedia.co.in', 'bigbasket.com',
  'jiomart.com', 'bookmyshow.com', 'pvrinox.com', 'districtonline.in',
  // finance (highest CPA; wrap now, earn the moment the publisher program is approved)
  // Finance, as the owner listed it 10 Nov ("banking partners ke liye wo bhi cuelinks, vcommission, admitad,
  // linkinr par available hai"). Aggregators measured on our own accounts: no campaign yet on Cuelinks /
  // LinkInR / Admitad / vCommission, so they need direct publisher programs - but they are wrapped from day
  // one, which means the day an approval lands it pays with no deploy and no code change.
  'bankbazaar.com', 'paisabazaar.com', 'policybazaar.com', 'coverfox.com', 'insurancedekho.com', 'cardinsider.com',
  'godigit.com', 'hdfcergo.com', 'getditto.com', 'groww.in', 'zerodha.com', 'navi.com', 'bajajfinserv.in',
  'moneyview.in', 'kreditbee.in', 'hdfcbank.com', 'icicilombard.com', 'bobcards.com', 'bobfinancial.com',
  'airtelpayments.bank.in', 'equitas.bank.in', 'fibe.in', 'creditmantri.com', 'emergencypaisa.com',
  // issuer hosts that LinkInR already pays on: LinkInR runs first, so it keeps them; listing them here only
  // means that if a Cuelinks approval ever lands they route through Cuelinks instead (deep path the owner wants)
  'hdfc.bank.in', 'axis.bank.in', 'idfcfirst.bank.in', 'creditcards.federalbank.co.in', 'au.bank.in',
  'bankofbaroda.bank.in', 'kotak811.com', 'zurichkotak.com', 'acko.com',
  // Audited 10 Nov against Cuelinks, LinkInR, vCommission (54 D2C brands) and Admitad (2 campaigns): these
  // verticals have NO campaign on any of the four networks yet, so they still pay nothing today - but they are
  // wrapped so the exact deep path survives and an approval pays with no deploy. Grocery/10-minute is the
  // clearest gap: blinkit, zepto, instamart, bigbasket, jiomart have nothing on any network. Food likewise:
  // swiggy, zomato, dominos, pizzahut, eatsure, ovenstory. The only food 'campaign' found was ubereats at
  // 0.14/click, i.e. noise, not a partner.
  'blinkit.com', 'zepto.com', 'swiggy.com', 'instamart.swiggy.com', 'zomato.com', 'bigbasket.com', 'jiomart.com',
  'dominos.co.in', 'pizzahut.co.in', 'eatsure.com', 'ovenstory.in', 'ubereats.com', 'dunzo.com', 'licious.in',
  'dmart.in', 'milkbasket.com', 'countrydelight.in', 'eatclub.in', 'faasos.com', 'behrouz.in', 'freshmenu.com',
  'pvrinox.com', 'bookmyshow.com', 'tatacliq.com', 'snapdeal.com', 'reliancedigital.in', 'searchbff.tatacliq.com',
  'redbus.in', 'ixigo.com', 'zingbus.com', 'abhibus.com', 'bharattaxi.com', 'meru.in', 'quickride.in',
  'savaari.com', 'oyorooms.com', 'airbnb.co.in', 'saffronstays.com', 'spicejet.com', 'akasaair.com', 'fly91.in',
  'bookme.allianceair.in', 'cathaypacific.com', 'britishairways.com', 'budgetair.com', 'emirates.com',
  'expedia.com', 'singaporeair.com', 'srilankan.com', 'easemytrip.com', 'goindigo.in',
  'amazon.in', 'mi.com', 'in-go.buy.mi.com',
];

/**
 * OWNER 10 Nov ("ab maine env mai cuelink update kr diya"): the allow-list used to be three hardcoded
 * domains, so joining a new advertiser in Cuelinks still paid nothing until someone edited code and
 * shipped it. It is now environment-extensible, in the order the owner actually works:
 *   CUELINKS_EXTRA_MERCHANTS="cleartrip.com,redbus.in,amazon.in"  -> add merchants you joined
 *   CUELINKS_ALL_MERCHANTS=1                                     -> wrap every merchant domain
 * Tracking uses the publisher cid (326794, per the current per-publisher linkkit), so a newly joined
 * merchant starts being attributed from the moment its domain is listed - no deploy of new code.
 * Unlisted domains still go direct, which is the safe default: Cuelinks cannot pay for a campaign the
 * publisher has not joined, and a wrapped-but-unjoined link would hide that fact.
 */
function cuelinksAllowList(): Set<string> {
  const extra = (process.env.CUELINKS_EXTRA_MERCHANTS || '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^www\./, ''))
    .filter(Boolean);
  const base = cuelinksOnlyJoined() ? CUELINKS_APPROVED_ONLY : CUELINKS_BASE_MERCHANTS;
  // Paying-first: an unapproved merchant that another joined network carries is removed here, so the
  // chain falls through to the network that actually pays instead of a Cuelinks wrap that earns nothing.
  const keep = base.filter((d) => !payingAlternative(d));
  return new Set<string>([...keep, ...extra]);
}

/** True when every merchant domain may be wrapped (owner opted in explicitly). */
/**
 * OWNER 10 Nov ("ajio, myntra wagera tho hai cuelinks pr"): measured on linksredirect.com with cid 326794 -
 * a merchant that is NOT joined yet still receives the EXACT deep path (myntra.com/men-tshirts and
 * redbus.in/bus-tickets/indore-to-bhopal both 302'd to themselves), while a joined one (cleartrip, croma)
 * hops through its tracker with ulp=<deep path>. So wrapping every merchant we have applied for is strictly
 * free: no deep-link loss today, and commission starts on approval with no deploy. Set
 * CUELINKS_ONLY_JOINED=1 to fall back to the strict approved-only list.
 */
function cuelinksOnlyJoined(): boolean {
  return /^(1|true|yes|on)$/i.test((process.env.CUELINKS_ONLY_JOINED || '').trim());
}

/** Applied on Cuelinks and either approved or awaiting approval (pays on approval, deep path always kept). */
const CUELINKS_APPLIED_ONLY = ['myntra.com', 'ajio.com', 'flipkart.com', 'abhibus.com', 'agoda.com'];

/**
 * OWNER 10 Nov: "Baaki 62 Cuelinks-wrapped merchants seedha site par land karte hain, yaani unse paisa
 * nahi aata - aana chaiye, Cuelinks partner hai humara". Correct, and the reason is account-side, not
 * code: Cuelinks pays only for the campaigns THIS publisher has been approved on. A wrapped-but-unapproved
 * merchant lands on the merchant with no commission. Where another network we are actually joined on
 * carries the same merchant, that network must win, because a homepage that pays beats a deep link that
 * pays nothing. Set CUELINKS_DEEP_FIRST=1 to keep Cuelinks' deep path everywhere instead.
 */
function cuelinksDeepFirst(): boolean {
  return /^(1|true|yes|on)$/i.test((process.env.CUELINKS_DEEP_FIRST || '').trim());
}

/** True when Cuelinks can actually pay for this domain on our account (approved list only). */
export function cuelinksPaysNow(domain: string): boolean {
  const d = String(domain || '').toLowerCase().replace(/^www\./, '');
  return CUELINKS_APPROVED_ONLY.some((a) => d === a || d.endsWith(`.${a}`));
}

/** Another joined network can pay for this merchant, so Cuelinks must not shadow it. */
function payingAlternative(domain: string): boolean {
  if (cuelinksDeepFirst() || cuelinksPaysNow(domain)) return false;
  try { return Boolean(linkinrCampaignFor(`https://${domain}/`)); } catch { return false; }
}

/** Approved-on-this-account domains only, used when CUELINKS_ONLY_JOINED=1. */
const CUELINKS_APPROVED_ONLY = [
  // Verified access_status='open' on THIS publisher account (full vertical audit, 10 Nov 13:xx IST):
  // makemytrip 112.5/sale, goibibo 210/sale, shopsy 7.5%, cleartrip 67.5/sale, nykaa 4.2%, croma 3.38%,
  // lenovo 3%, oppo 2.63%, realme 1.05%, qatarairways 1.5%.
  'makemytrip.com', 'goibibo.com', 'shopsy.in', 'cleartrip.com', 'nykaa.com', 'croma.com',
  'lenovo.com', 'oppo.com', 'realme.com', 'qatarairways.com',
  // akasaair.com confirmed by a live tracker hop (tracking.astonmediaww.com) on 10 Nov.
  'akasaair.com',
  // easemytrip.com REMOVED: an earlier API read attributed a 172.5 'Per Acquisition' campaign to it, but the
  // domain-matched re-check shows no campaign for easemytrip.com and linksredirect passes it straight through,
  // so claiming it as approved would credit a payout that does not exist.
];

function cuelinksWrapAll(): boolean {
  return /^(1|true|yes|on)$/i.test((process.env.CUELINKS_ALL_MERCHANTS || '').trim());
}

const CUELINKS_MERCHANTS = new Set(CUELINKS_BASE_MERCHANTS);

/** Read-only accessor for the admin coverage view (owner 27 Oct). */
export function cuelinksKnownMerchants(): string[] { return [...cuelinksAllowList()]; }
// Campaign refs (public ids, for the dashboard): makemytrip.com = 3801
// "MakeMyTrip (Hotels)" (access open, deeplink_allowed false — deep-path
// commission not guaranteed but the hop lands on the exact page), goibibo.com =
// 3942 "Goibibo Hotels" (open). Tracking uses OUR per-publisher cid 326794
// (returned by the official /links/convert API), NOT the campaign id.

/** Build a working Cuelinks linkkit deeplink: verified format
 *  https://linksredirect.com/?cid=<campaign>&subid=<publisher>&source=<site>&url=<encoded>
 *  (the old type=nl&campaign= format 301'd to the Cuelinks homepage — dead). */
export function cuelinksMerchantUrl(dest: string, tier: 'approved' | 'applied' | 'all' = 'all'): string | null {
  const c = settings.cuelinks;
  if (!c.publisherId) return null;
  let domain: string;
  try { domain = new URL(dest).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
  if (tier === 'applied') {
    // Approved OR awaiting approval. Both keep the exact deep path, and the pending ones start paying the day
    // Cuelinks approves them - which is what the owner asked for ("ajio, myntra wagera tho hai cuelinks pr").
    // These win over LinkInR because LinkInR drops the destination URL (ajio/flipkart exits land on a generic
    // campaign page), while a Cuelinks hop preserves it.
    const applied = new Set<string>([...CUELINKS_APPROVED_ONLY, ...CUELINKS_APPLIED_ONLY]);
    let hit = applied.has(domain);
    if (!hit) for (const d of applied) if (domain.endsWith(`.${d}`)) { hit = true; break; }
    if (!hit) return null;
  } else if (tier === 'approved') {
    // Only merchants measured as ACCESS APPROVED on this publisher account (they actually pay today).
    // Used ahead of LinkInR so a confirmed flat payout (mmt 112.5, goibibo 210, cleartrip 67.5, EMT 172.5,
    // nykaa 4.2%, croma 3.38%) is never handed to another network.
    const approved = new Set<string>(CUELINKS_APPROVED_ONLY);
    for (const d of (process.env.CUELINKS_EXTRA_MERCHANTS || '').split(',')) {
      const v = d.trim().toLowerCase().replace(/^www\./, '');
      if (v) approved.add(v);
    }
    if (!approved.has(domain)) return null;
  } else if (!cuelinksWrapAll()) {
    const allowed = cuelinksAllowList();
    // Subdomain aware: in.bookmyshow.com and m.myntra.com must match bookmyshow.com / myntra.com.
    let hit = allowed.has(domain);
    if (!hit) for (const d of allowed) if (domain.endsWith(`.${d}`)) { hit = true; break; }
    if (!hit) return null;
  }
  // Mirrors the API-generated tracking_url (source=api) + our subid (sub_ids_allowed=true)
  // OWNER 12 Nov: one place decides the cid (a publisher id in CUELINKS_CID produced
  // cuelinks.com/broken-links on every exit) and one verified link shape is used.
  return buildCuelinksDeepLink(dest, c.publisherId);
}


/** One extra network = one merchant allow-list + one template. Fail-closed on both. */
interface EnvNetworkSpec {
  network: string;
  merchantsEnv: string;
  templateEnv: string;
  /** Templates baked into the build, used when no env template is set (evergreen partner links). */
  builtin?: Record<string, string>;
}

/**
 * OWNER 10 Nov: "booking.com ka deeplink, evergreen wala link hai isko add kro jiss se booking.com pr
 * deeplink ho ske" - he handed over the CJ (Commission Junction) click link
 * https://www.dpbolvw.net/click-101903513-17293139 plus its 1x1 image pixel. Verified end to end from
 * here: that URL with ?url=<destination> walks dpbolvw.net -> cj.dotomi.com -> emjcd.com and lands on
 * the EXACT Booking.com property page with aid=8133105 and
 * label=affnetcj-17293139_pub-8098022_site-101903513, i.e. real CJ attribution, not a bare homepage hop.
 * CJ is a network of its own, so it gets its own layer: book a hotel and Booking.com is paid via CJ,
 * never via Cuelinks/Admitad. The image pixel is a browser-side tag and is NOT needed here - the click
 * link already carries the tracking, and our exits never render third-party pixels.
 * Booking.com stays evergreen because the CJ click id does not rotate; more CJ merchants can be added
 * later through CJ_MERCHANTS / CJ_LINK_TEMPLATES with no deploy.
 */
const CJ_EVERGREEN: Record<string, string> = {
  'booking.com': 'https://www.dpbolvw.net/click-101903513-17293139?url={DESTINATION}',
};

const ENV_NETWORKS: EnvNetworkSpec[] = [
  { network: 'admitad', merchantsEnv: 'ADMITAD_MERCHANTS', templateEnv: 'ADMITAD_LINK_TEMPLATE' },
  { network: 'vcommission', merchantsEnv: 'VCOMMISSION_MERCHANTS', templateEnv: 'VCOMMISSION_LINK_TEMPLATE' },
  { network: 'inrdeals', merchantsEnv: 'INRDEALS_MERCHANTS', templateEnv: 'INRDEALS_LINK_TEMPLATE' },
  { network: 'cj', merchantsEnv: 'CJ_MERCHANTS', templateEnv: 'CJ_LINK_TEMPLATE', builtin: CJ_EVERGREEN },
];

/** Domain match that also covers subdomains: hotels.booking.com matches a booking.com entry. */
function domainMatches(domain: string, listed: string): boolean {
  return domain === listed || domain.endsWith(`.${listed}`);
}

/** Finds the listed/builtin entry that covers this domain, subdomains included. */
function pickForDomain<T>(map: Record<string, T>, domain: string): T | null {
  if (Object.prototype.hasOwnProperty.call(map, domain)) return map[domain];
  const hit = Object.keys(map)
    .filter((k) => domainMatches(domain, k))
    .sort((a, b) => b.length - a.length)[0];
  return hit ? map[hit] : null;
}

/** Built-in (evergreen) template for a domain, if this network ships one. */
function builtinTemplate(spec: EnvNetworkSpec, domain: string): string | null {
  const tpl = spec.builtin ? pickForDomain(spec.builtin, domain) : null;
  if (!tpl) return null;
  return tpl.startsWith('https://') && tpl.includes('{DESTINATION}') ? tpl : null;
}

/**
 * Per-domain template map, e.g. VCOMMISSION_LINK_TEMPLATES='{"ajio.com":"https://track.vcommission.com/click?campaign_id=10364&pub_id=132657&deeplink={DESTINATION}"}'.
 * Admitad and vCommission hand out ONE tracking base per campaign, so a merchant allow-list plus a
 * single template cannot cover the account: the map is what lets 54 vCommission campaigns work at once
 * without a deploy. The single-template variable stays supported for a one-campaign account.
 */
function envTemplateMap(name: string): Record<string, string> {
  const raw = (process.env[name] || '').trim();
  if (!raw.startsWith('{')) return {};
  try {
    const parsed = JSON.parse(raw);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const domain = String(k).toLowerCase().replace(/^www\./, '');
      const tpl = String(v || '').trim();
      if (domain && tpl.startsWith('https://') && tpl.includes('{DESTINATION}')) out[domain] = tpl;
    }
    return out;
  } catch {
    return {};
  }
}

function envList(name: string): string[] {
  return (process.env[name] || '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^www\./, ''))
    .filter(Boolean);
}

/** Which env network claims this domain, if any (no link building). */
export function envNetworkFor(domain: string): string | null {
  for (const spec of ENV_NETWORKS) {
    if (builtinTemplate(spec, domain)) return spec.network;
    if (envList(spec.merchantsEnv).some((d) => domainMatches(domain, d))) return spec.network;
    if (pickForDomain(envTemplateMap(spec.templateEnv + 'S'), domain)) return spec.network;
  }
  return null;
}

/** Builds the tracking URL for the env network that claims this domain, or null. */
function envTemplateNetworkFor(domain: string, dest: string): { network: string; url: string } | null {
  for (const spec of ENV_NETWORKS) {
    const builtin = builtinTemplate(spec, domain);
    const listed = envList(spec.merchantsEnv).some((d) => domainMatches(domain, d));
    const perDomain = pickForDomain(envTemplateMap(spec.templateEnv + 'S'), domain);
    if (!listed && !perDomain && !builtin) continue;
    const tpl = perDomain || (process.env[spec.templateEnv] || '').trim() || builtin || '';
    if (!tpl.startsWith('https://') || !tpl.includes('{DESTINATION}')) return null; // fail closed
    return { network: spec.network, url: tpl.replace('{DESTINATION}', encodeURIComponent(dest)) };
  }
  return null;
}

/**
 * Pure, DB-free routing preview: which layer WOULD pay for this domain right now, using only what is
 * configured in the environment and the static maps. The coverage report uses this so it can be
 * regenerated without touching production MySQL. It deliberately answers "who pays today", not
 * "which layer wins after admin overrides" - admin rows live in the DB and always outrank this.
 */
export function affiliateNetworkFor(domain: string): string | null {
  const d = domain.toLowerCase().replace(/^www\./, '');
  const envNet = envNetworkFor(d);
  if (envNet) return envNet;
  if (AMAZON_DOMAINS.test(d)) return 'amazon-associates';
  // GroMo advisor link for a mapped banking product (finance domains only - travel is never touched).
  try { if (gromoLinkFor(d, d)) return 'gromo'; } catch { /* ignore */ }
  if (cuelinksAllowList().has(d) || cuelinksWrapAll()) return 'cuelinks';
  // LinkInR campaigns are a static sheet inside the module (no env gate needed).
  try { if (linkinrCampaignFor(`https://${d}/`) ) return 'linkinr'; } catch { /* ignore */ }
  // Ekaro/EarnKaro can only convert when its key exists; otherwise it is an honest direct hop.
  if (Boolean((process.env.EKARO_API_KEY || '').trim())) return 'ekaro';
  return null;
}

const AMAZON_DOMAINS = /(^|\.)(amazon\.(?:in|com|co\.uk|de|ca|fr|it|es|nl|sg|ae|com\.au|com\.br|com\.mx|jp|co\.jp)|amzn\.to)$/i;

/**
 * Amazon Associates attribution (owner's store tag): append ?tag=<ours> to the
 * EXACT product URL the price came from. Replaces any foreign tag. Pure function
 * over the URL — acquisition and destination are untouched, only attribution
 * is added. Returns null for non-Amazon destinations or an empty tag setting.
 */
export function amazonAssociatesUrl(dest: string): string | null {
  const tag = settings.amazonAssociates?.tag;
  if (!tag) return null;
  let u: URL;
  try { u = new URL(dest); } catch { return null; }
  if (!AMAZON_DOMAINS.test(u.hostname.toLowerCase())) return null;
  u.searchParams.set('tag', tag); // last write wins: our store, never a foreign affiliate's
  return u.toString();
}

/**
 * Resolve an affiliate profile and build the tracking URL for a target
 * product URL. Never invents IDs: an unconfigured company resolves to a
 * direct hop (network=null) and the user still reaches the exact destination.
 */
/** Tracking/redirect hosts: a URL already on one of these is OUR monetized link
 *  (manual finance inventory template, a cab book link, an owner-typed affiliate URL).
 *  Re-converting it would double-wrap and lose the destination page, so
 *  buildSecureDeeplink returns it untouched (owner 27 Oct). */
const ALREADY_TRACKED_HOSTS = /(^|\.)(linksredirect\.com|fktr\.in|myntr\.it|earnkaro\.com|ekaro\.[a-z.]+|affiliaters\.in|bitli\.in|linkinr\.[a-z.]+|vcommission\.com|inr\.deals|cuelinks\.com|cashkaro\.com|amzn\.to|go\.redirectingat\.com|sjv\.io|linksynergy\.com|clicweb|pxf\.io|dl\.flipkart\.com)$/i;

export function looksAlreadyTracked(url: string): boolean {
  try { return ALREADY_TRACKED_HOSTS.test(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

export async function buildSecureDeeplink(targetUrl: string, opts: { companySlug?: string; vertical?: string } = {}): Promise<SecureDeeplinkResult> { 
  // Already-tracked link: pass through untouched (never double-monetize).
  if (looksAlreadyTracked(targetUrl)) {
    return { trackingUrl: targetUrl, network: 'already_tracked', matchedProfile: 'already_tracked' };
  }
  // The GroMo advisor URL is ALREADY the tracked application landing (it carries the advisor code), so it must
  // never be handed to a network afterwards. Without this the featured-partner card's click would be treated as
  // an unmapped host and could fall into a Cuelinks wrap that pays nothing.
  if (isGromoUrl(targetUrl)) {
    return { trackingUrl: targetUrl, network: 'gromo', matchedProfile: 'gromo_advisor' };
  }
  const domain = safeDomain(targetUrl);
  const store = getStore();
  // 1. Admin-managed affiliate_configs (slug, exact domain, or registrable-domain
  //    suffix match — a profile saved for 'yatra.com' also covers hotel.yatra.com,
  //    flights.yatra.com, www.yatra.com; the LONGEST domain wins, so a more
  //    specific profile ('hotel.yatra.com') can still override a broad one).
  try {
    const slug = (opts.companySlug || '').toLowerCase().slice(0, 64);
    // Registrable-domain candidates so a profile saved for 'yatra.com' also
    // covers hotel.yatra.com / flights.yatra.com / www.yatra.com. Longest
    // company_domain wins, so a specific profile can override a broad one.
    const labels = domain.split('.').filter(Boolean);
    const parent2 = labels.length >= 2 ? labels.slice(-2).join('.') : domain;
    const parent3 = labels.length >= 3 ? labels.slice(-3).join('.') : domain;
    const rows = await store.query<any>(
      `SELECT network, campaign_key, template, subid_param, extra_params, monetization, affiliate_id FROM affiliate_configs
       WHERE active = 1 AND (slug = ? OR company_domain = ? OR company_domain = ? OR company_domain = ?)
       ORDER BY CHAR_LENGTH(company_domain) DESC LIMIT 1`, [slug, domain, parent2, parent3]);
    const r = rows?.[0];
    // Owner 27 Oct: merchants with NO affiliate program (Blinkit/Zepto/Instamart/BigBasket)
    // are marked monetization='adsense' in the admin registry. They take the honest direct
    // hop — the money comes from the AdSense unit on the exit page — instead of a pointless
    // Cuelinks/Ekaro conversion attempt that can only fail and add latency.
    if (r && String(r.monetization || '').toLowerCase() === 'adsense' && !r.template) {
      return { trackingUrl: targetUrl, network: 'direct', matchedProfile: 'adsense_only' };
    }
    if (r?.template) {
      const extra = parseJsonObj(r.extra_params);
      const url = renderTemplate(String(r.template), targetUrl, extra, String(r.subid_param || 'subid'));
      return { trackingUrl: url, network: String(r.network || 'direct'), matchedProfile: 'affiliate_configs' };
    }
  } catch { /* table absent — fall through */ }
  // 1.4 GroMo advisor link (owner 10 Nov: "gromo humera partner hai wo pura banking products deta hai").
  // GroMo is a landing link per banking product (https://sales.gromo.in/ac/<CODE>), so it cannot carry the
  // issuer's deep path - and for a finance "Apply Now" it does not need to: that landing page IS the tracked
  // application. Runs after the admin override (so a manual template still wins) and before every network
  // fallback, because a GroMo lead pays where an unapproved Cuelinks wrap pays nothing.
  const gromoHint = (opts.companySlug || domain.split('.')[0] || '').trim();
  const gromoLink = gromoLinkFor(gromoHint, domain, targetUrl, opts.vertical) || gromoLinkFor(domain, domain, targetUrl, opts.vertical);
  if (gromoLink) {
    return { trackingUrl: gromoClickUrl(gromoLink, gromoHint), network: 'gromo', matchedProfile: 'gromo_advisor' };
  }
  // 1.5 Amazon Associates: our own store tag on the exact amazon.* product URL.
  // Runs after admin affiliate_configs (explicit admin override still wins) and
  // before network fallbacks: a direct amazon.in link must never route through
  // Cuelinks when we have our own Associates store for it.
  const amz = amazonAssociatesUrl(targetUrl);
  if (amz) return { trackingUrl: amz, network: 'amazon-associates', matchedProfile: 'amazon_associates' };
  // 2. Per-domain templates captured by affiliate sync workers
  try {
    const rows = await store.query<any>(
      `SELECT network_id, deep_link_template, campaign_id, sub_id FROM affiliate_links
       WHERE vendor_domain = ? LIMIT 1`, [domain]);
    const r = rows?.[0];
    if (r?.deep_link_template) {
      const url = renderTemplate(String(r.deep_link_template), targetUrl, { campaign: r.campaign_id || '', subid: r.sub_id || '' }, 'subid');
      return { trackingUrl: url, network: String(r.network_id || 'direct'), matchedProfile: 'affiliate_links' };
    }
  } catch { /* fall through */ }
  // 2.5 OWNER 10 Nov: "jitne v cuelinks se hai wo cuelinks se commission de, jitne direct hai wo
  // direct se de, aur jo admitad, inrdeals, earnkaro wagera se hai unko waha se dene do". Each extra
  // network is driven by a merchant allow-list plus one template, so a merchant is routed to the
  // network it was actually joined on and never double-counted:
  //   ADMITAD_MERCHANTS + ADMITAD_LINK_TEMPLATE
  //   VCOMMISSION_MERCHANTS + VCOMMISSION_LINK_TEMPLATE
  //   INRDEALS_MERCHANTS + INRDEALS_LINK_TEMPLATE
  // (Cuelinks stays network 3 below; Ekaro/EarnKaro stays 3.7; direct stays last.)
  const envNet = envTemplateNetworkFor(domain, targetUrl);
  if (envNet) return { trackingUrl: envNet.url, network: envNet.network, matchedProfile: 'env_template' };
  // 3. Cuelinks known-merchant campaigns (publisher 278473): monetized linkkit
  //    deeplink for every joined merchant — makemytrip.com today.
  // 3.5 LinkInR campaigns (owner sheet, 21 Oct 2026): monetize every merchant
  //     that has an active campaign but NO direct partner. Direct partners
  //     resolved above (admin configs, Amazon Associates, Cuelinks-joined
  //     MMT/Goibibo) always win; this layer only catches the rest, so every
  //     remaining exit earns affiliate revenue instead of a bare hop.
  // Owner 22 Oct: cab in-app booking links (m.uber.com/looking, book.olacabs.com)
  // carry the prefilled pickup + drop trip. LinkInR does NOT deep-link (the
  // destination URL is dropped) — converting these would land the user on the
  // campaign's generic page and silently lose the trip. Their affiliate
  // attribution (client_id + admin utm params) is already baked into the URL by
  // /api/cab/book, so they stay direct here.
  const cabBookLink = /^https:\/\/(m\.uber\.com\/looking|book\.olacabs\.com\/|rapido\.cc\/)/.test(targetUrl);
  // 3. Cuelinks merchants that are ACCESS APPROVED on this account: they pay today and at better rates than a
  // generic network, so they are claimed before LinkInR ("each merchant paid by the network it was joined on").
  const cuelinksApproved = cuelinksMerchantUrl(targetUrl, 'approved');
  if (cuelinksApproved) return { trackingUrl: cuelinksApproved, network: 'cuelinks', matchedProfile: 'cuelinks_approved' };
  const cuelinksApplied = cuelinksMerchantUrl(targetUrl, 'applied');
  if (cuelinksApplied) return { trackingUrl: cuelinksApplied, network: 'cuelinks', matchedProfile: 'cuelinks_applied' };
  const linkinr = cabBookLink ? null : await linkinrDeepTrackingUrl(targetUrl);
  if (linkinr) return { trackingUrl: linkinr, network: 'linkinr', matchedProfile: 'linkinr' };
  // 3.5 every other merchant we have applied for on Cuelinks (measured 10 Nov: an un-approved campaign is a pure
  // pass-through that keeps the exact deep path - myntra.com/men-tshirts 302s to itself - so this layer costs the
  // user nothing and starts paying the day approval lands). It sits AFTER LinkInR because LinkInR campaigns pay
  // today, and money today beats money on approval.
  const cuelinks = cuelinksMerchantUrl(targetUrl, 'all');
  if (cuelinks) return { trackingUrl: cuelinks, network: 'cuelinks', matchedProfile: 'cuelinks_fallback' };
  // 3. Cuelinks. Checked AFTER LinkInR because LinkInR holds real paying campaigns (local registry lookup, so
  // the order costs nothing) while the Cuelinks list is now broad: wrapping an un-approved merchant is a
  // pass-through that keeps the deep path and starts paying on approval. Never double-attributed - one click
  // is claimed by exactly one network.
  // 3.7 Ekaro converter (owner rule 22 Oct): every remaining retailer deeplink
  //     with no direct partnership (today: grocery exits — Blinkit, Zepto,
  //     Instamart, BigBasket, Flipkart Minutes — and any other campaign-less
  //     merchant) gets an EarnKaro/Ekaro monetized link. Needs EKARO_API_KEY;
  //     absent or rejected -> honest direct hop, self-heals when the key lands.
  if (!cabBookLink) {
    const ekaro = await ekaroTrackingUrl(targetUrl);
    if (ekaro) return { trackingUrl: ekaro, network: 'ekaro', matchedProfile: 'ekaro_converter' };
  }
  // 4. Direct — honest, no invented parameters
  return { trackingUrl: targetUrl, network: null, matchedProfile: 'direct' };
}

/** Template renderer: {url}=single-encoded, {url2}=double-encoded (vCommission u=),
 *  {subid}/{campaign}/{click} from extra/opts. Unknown placeholders are removed. */
function renderTemplate(tpl: string, dest: string, extra: Record<string, string>, subidParam: string): string {
  const out = tpl
    .replace(/\{url2\}/g, encodeURIComponent(encodeURIComponent(dest)))
    .replace(/\{url\}/g, encodeURIComponent(dest))
    .replace(new RegExp(`\\{${subidParam}\\}|\\{subid\\}`, 'g'), encodeURIComponent(extra.subid || settings.cuelinks.subId || 'try1second'))
    .replace(/\{campaign\}/g, encodeURIComponent(extra.campaign || ''))
    .replace(/\{click\}/g, crypto.randomBytes(6).toString('hex'));
  return out.replace(/\{[a-z0-9_]+\}/gi, '');
}

function parseJsonObj(v: any): Record<string, string> {
  if (!v) return {};
  try { const j = typeof v === 'string' ? JSON.parse(v) : v; return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}

/** Click recording for attribution (best-effort, mirrors Section 15 rules). */
export async function recordPointerClick(dest: string, offerId: string | undefined, network: string | null): Promise<string | null> {
  const clickId = crypto.randomUUID();
  try {
    const store = getStore();
    await store.execute(
      `INSERT INTO affiliate_clicks (offer_id, network_id, vendor_domain, destination_url, click_id, user_id)
       VALUES (?, ?, ?, ?, ?, NULL)`,
      [offerId ? (Number(String(offerId).match(/\d+/)?.[0]) || null) : null, network || 'direct', safeDomain(dest), dest.slice(0, 2000), clickId],
    );
  } catch (e) { log.debug('Affiliate', 'click recording skipped', {}); }
  return clickId;
}

/** Owner 24 Oct ("payment-page deeplinks"): when a scraped row ships without its
 *  product URL, the Order Now pointer was EMPTY — web opened a blank tab and
 *  Flutter dropped to the compare page, so the user never reached the merchant
 *  page where they pay. This builds an HONEST per-merchant SEARCH deeplink for
 *  the item title (a real published page pattern, never a fabricated product
 *  URL): the user lands on the merchant's own search for exactly that item,
 *  the affiliate converter (/api/out → Cuelinks/Ekaro) wraps it unchanged.
 *  Unknown vendor -> '' (old behaviour, no invention). */
import { merchantDeepLink } from './merchantLinks';

export function merchantSearchFallback(vendor: string, title: string, vertical?: string, travel?: { route?: string; date?: string; city?: string }): string {
  // Owner 27 Oct ("kuch website pr deeplink ho raha hai par kuch pr ni — sb pr ho
  // jaye"): the full confirmed merchant registry is served by merchantDeepLink.
  const deep = merchantDeepLink(vendor, title, vertical, travel || {});
  if (deep) return deep;
  const v = String(vendor || '').toLowerCase();
  const q = encodeURIComponent(String(title || '').trim().slice(0, 80));
  if (!v || !q) return '';
  const has = (...keys: string[]) => keys.some((k) => v.includes(k));
  // Owner 24 Oct evening ("payment-page deeplinks"): travel merchants get the
  // ROUTE-PREFILLED SRP, never their homepage. Route comes from the offer's own
  // travel block ("indore to delhi"); IATA codes from the shared airport table.
  // If we cannot resolve both endpoints honestly we keep the shallower page —
  // we never invent a route that was not searched.
  const mmtFlightSrp = (): string => {
    const legs = String(travel?.route || '').toLowerCase().split(/\s+to\s+/);
    if (legs.length !== 2) return '';
    const from = IATA[legs[0].trim()];
    const to = IATA[legs[1].trim()];
    if (!from || !to) return '';
    const d = String(travel?.date || '');
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
    if (!iso) return '';
    const [y, m, day] = iso.split('-');
    const it = `${from}-${to}-${day}/${m}/${y}`;
    return `https://www.makemytrip.com/flight/search?itinerary=${encodeURIComponent(it)}&tripType=O&paxType=1-A-C&intl=false&cabinClass=E&cc=INR`;
  };
  if (has('amazon')) return `https://www.amazon.in/s?k=${q}`;
  if (has('flipkart')) return `https://www.flipkart.com/search?q=${q}`;
  // Shopsy (shopsy.in) replaced Meesho on 5 Nov. The exit is a plain search URL; the
  // Cuelinks linkkit hop is applied by cuelinksMerchantUrl() (publisher 278473).
  if (has('shopsy')) return `https://www.shopsy.in/search?q=${q}`;
  // DigiHaat (ONDC multi-seller marketplace; owner's Cuelinks partner 17 Nov). Its search page is the honest
  // destination: the term is carried in ?q= and the Cuelinks hop in front of it is applied by the caller.
  if (has('digihaat')) return `https://digihaat.in/en/search?q=${q}`;
  if (has('myntra')) return `https://www.myntra.com/${encodeURIComponent(String(title || '').trim().toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, '-').slice(0, 60))}`;
  if (has('ajio')) return `https://www.ajio.com/search/?text=${q}`;
  if (has('tata') && has('cliq')) return `https://www.tatacliq.com/search/?searchCategory=all&text=${q}`;
  if (has('swiggy') && has('instamart')) return `https://www.swiggy.com/instamart/search?query=${q}`;
  if (has('swiggy')) return `https://swiggy.com/search?query=${q}`;
  if (has('blinkit')) return `https://blinkit.com/s/?q=${q}`;
  if (has('zepto')) return `https://www.zepto.com/search?query=${q}`;
  if (has('bigbasket', 'bb now')) return `https://www.bigbasket.com/ps/?q=${q}`;
  if (has('zomato')) return `https://www.zomato.com/search?query=${q}`;
  if (has('domino')) return `https://www.dominos.co.in/menu`;
  if (has('bookmyshow')) return 'https://in.bookmyshow.com/explore/movies';
  if (has('makemytrip')) {
    if (vertical === 'flights') return mmtFlightSrp() || `https://www.makemytrip.com/flights/`;
    if (vertical === 'bus') {
      const legs = String(travel?.route || '').split(/\s+to\s+/i);
      const d = String(travel?.date || '');
      if (legs.length === 2 && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
        const [y, m, day] = d.split('-');
        const f = legs[0].trim().replace(/\s+/g, '-');
        const t = legs[1].trim().replace(/\s+/g, '-');
        return `https://www.makemytrip.com/bus/search/${encodeURIComponent(f)}/${encodeURIComponent(t)}/${day}-${m}-${y}`;
      }
    }
    return `https://www.makemytrip.com/${vertical === 'bus' ? 'bus/' : ''}`;
  }
  return '';
}
