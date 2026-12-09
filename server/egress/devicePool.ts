/**
 * Device egress pool — our own rotating residential network.
 *
 * OWNER 8 Dec 2026: "residential proxy hai ni apne paas, apne ko aisa technology bnana hai ki humera hr call aisa
 * lge ki rotational proxy hai, ab humere paas 500 user hai android mai real user tho ye dikat ni aana chaiye".
 *
 * THE PROBLEM IT SOLVES (measured 8 Dec, see rescueFetch.ts): MMT and hermes.goibibo.com refuse our server's
 * datacenter ASN at the edge — a real Chrome on the same box is refused too ("200-OK" 8-byte Akamai stub,
 * "Access Denied"). No TLS, header or browser trick fixes an ASN verdict. Only a residential IP does.
 *
 * THE PRINCIPLE: our Android app is already installed on real people's phones, on real residential connections. A
 * phone that is idle, on Wi-Fi, with the app open, can perform ONE plain HTTPS GET on our behalf and hand back the
 * bytes. Every call then leaves from a different home connection, which is exactly what a rotating residential proxy
 * sells — without a vendor.
 *
 * WHAT THIS IS NOT, and must never become:
 *   - It is not covert. The app shows an explicit "Help keep prices live" toggle with its own explanation, the user
 *     can switch it off at any time, and the toggle state is the only thing that makes a device eligible.
 *   - It never touches the user's traffic, cookies, accounts or data. A job is a URL on OUR partner allowlist, with
 *     headers WE wrote; the phone adds nothing of its own and sends nothing of the user's.
 *   - It never runs in the background or on mobile data: the client only polls while the app is in the foreground, on
 *     Wi-Fi, above a battery floor, and under a hard jobs-per-hour cap.
 *   - It stores no IP and no identity. A device is an HMAC of its key, so the pool can rotate and score without
 *     knowing who anyone is.
 *
 * FAIL-CLOSED: no eligible device, a timeout, or a bad body means `null` and the caller's ladder moves on. Nothing is
 * invented and nothing is retried in a loop.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { putRecipe, getRecipe } from '../acquisition/endpointRecipe';

export interface DeviceHello {
  deviceKey: string;
  wifi?: boolean;
  battery?: number | null;
  appVersion?: string;
  optIn?: boolean;
  /** true when this build can render a page in a WebView and hand back the DOM (needed for JS-challenge hosts). */
  webview?: boolean;
}

export interface DeviceRecord {
  id: string;
  lastSeen: number;
  wifi: boolean;
  battery: number | null;
  appVersion: string;
  optIn: boolean;
  jobs: number;
  ok: number;
  fail: number;
  lastJobAt: number;
  lastHost: string;
  cooldownUntil: number;
  jobsThisHour: number;
  hourStartedAt: number;
  /** This build can render pages in a WebView (Booking.com / Trip.com solve their JS challenge there). */
  webview: boolean;
  renders: number;
  rendersThisHour: number;
}

export interface DeviceJob {
  id: string;
  /**
   * `fetch` = plain HTTPS GET by the phone; `render` = load the page in a WebView and return the final DOM;
   * `harvest` = load the page in a WebView and return the DATA ENDPOINTS it called (url, method, headers, body) plus
   * the cookies the edge accepted — the one thing a real phone can win and our server cannot.
   */
  kind: 'fetch' | 'render' | 'harvest';
  /** harvest jobs: substrings that mark a request as interesting ("graphql", "searchresults", "hotel"). */
  want?: string[];
  /** How long the phone should let the page settle before reading the DOM (render jobs only). */
  waitMs?: number;
  url: string;
  host: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  createdAt: number;
  expiresAt: number;
  claimedBy: string | null;
  state: 'queued' | 'claimed' | 'done' | 'expired';
}

export interface DeviceResult {
  status: number;
  body: string;
  contentType: string;
  tookMs: number;
  /** Response headers the phone saw, at least set-cookie. This is what makes the session reusable. */
  headers?: Record<string, string>;
}

/**
 * Hosts a phone may fetch for us. A job URL outside this list is refused at BOTH ends, so a compromised client can
 * never turn the pool into an open proxy.
 */
const ALLOWED_HOSTS = [
  'www.makemytrip.com', 'makemytrip.com',
  'www.goibibo.com', 'goibibo.com', 'hermes.goibibo.com', 'm.goibibo.com',
  'www.booking.com', 'booking.com',
  'www.agoda.com', 'agoda.com',
  'www.trip.com', 'trip.com', 'us.trip.com',
  'www.dmart.in', 'digital.dmart.in', 'media.dmart.in',
  'www.cleartrip.com', 'www.yatra.com', 'www.ixigo.com', 'www.easemytrip.com',
  'www.oyorooms.com', 'www.airbnb.co.in', 'www.airbnb.com',
];

export function hostAllowed(url: string): boolean {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** A device is only eligible while it is opted in, awake, on Wi-Fi and not in a cooldown. */
const DEVICE_TTL_MS = 90_000;          // no heartbeat for this long = offline
const JOB_TTL_MS = 20_000;             // a job older than this is worthless (fares move)
const CLAIM_TIMEOUT_MS = 6_000;        // a claim that never reports back is released
const DEVICE_HOURLY_CAP = 60;          // per device, hard
const RENDER_HOURLY_CAP = 12;          // a WebView render is heavier than a fetch: far lower cap
const RENDER_BATTERY_FLOOR = 35;       // rendering costs real battery, so it needs more headroom
const MAX_BODY_BYTES = 3_000_000;
const MAX_QUEUE = 40;

const devices = new Map<string, DeviceRecord>();
const jobs = new Map<string, DeviceJob>();
const waiters = new Map<string, Array<(job: DeviceJob | null) => void>>();
const results = new Map<string, { resolve: (r: DeviceResult | null) => void; timer: NodeJS.Timeout }>();

/**
 * HOST SESSIONS (owner 9 Dec 2026: "jb rung se ye aa rahe hai tb inka endpoints curl cffi ko de kr baki jaisa fix
 * kr do ki result humesa aaye").
 *
 * A phone solves the gate once - DataDome/Akamai hand it a real session cookie - and until now that cookie was thrown
 * away with the body, so the very next request to the same host started from zero and had to win the challenge again.
 * The cookie the phone earned is now kept per host for SESSION_TTL_MS and attached to every later request for that
 * host: the device fetch itself, the curl_cffi/relay rung and the direct rung. The phone pays for the challenge once;
 * afterwards the impersonating client walks through with the session the real device already has.
 *
 * Only cookies a seller's own response set are stored, only for allowlisted hosts, and only the name=value pairs -
 * no user identity is ever invented or forwarded.
 */
/** Cookie attributes that look like name=value but are not cookies; storing them would send junk to the seller. */
const COOKIE_ATTRIBUTES = new Set([
  'path', 'domain', 'expires', 'max-age', 'samesite', 'secure', 'httponly', 'priority',
  'partitioned', 'version', 'comment', 'commenturl', 'discard', 'port',
]);

const SESSION_TTL_MS = Math.max(60_000, Number(process.env.T1S_DEVICE_SESSION_MS || 15 * 60_000));
const SESSION_MAX_HOSTS = 60;
const sessions = new Map<string, { at: number; cookie: string }>();

function hostOfUrl(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** Keep the set-cookie lines a host answered with, merged with what we already had for that host. */
export function rememberHostSession(url: string, setCookie: string | string[] | undefined): void {
  const host = hostOfUrl(url);
  if (!host) return;
  const raw = Array.isArray(setCookie) ? setCookie : [String(setCookie || '')];
  const pairs: string[] = [];
  for (const line of raw) {
    // Accepts both shapes the phone can send: a set-cookie header ("name=value; Path=/; HttpOnly") and a
    // document.cookie string from a WebView render ("a=1; b=2"). Only name=value pairs survive; attributes drop.
    for (const chunk of String(line || '').split(/,(?=\s*[A-Za-z0-9_-]+=)/)) {
      for (const part of chunk.split(';')) {
        const pair = part.trim();
        if (!/^[A-Za-z0-9_.-]+=[^;\s]*$/.test(pair)) continue;
        const name = pair.slice(0, pair.indexOf('=')).toLowerCase();
        if (COOKIE_ATTRIBUTES.has(name)) continue; // Path/Domain/Expires are attributes, not cookies
        pairs.push(pair);
      }
    }
  }
  if (!pairs.length) return;
  const prev = sessions.get(host);
  const merged = new Map<string, string>();
  if (prev && now() - prev.at < SESSION_TTL_MS) {
    for (const p of prev.cookie.split('; ')) { const i = p.indexOf('='); if (i > 0) merged.set(p.slice(0, i), p.slice(i + 1)); }
  }
  for (const p of pairs) { const i = p.indexOf('='); if (i > 0) merged.set(p.slice(0, i), p.slice(i + 1)); }
  if (sessions.size > SESSION_MAX_HOSTS && !sessions.has(host)) sessions.clear();
  sessions.set(host, { at: now(), cookie: [...merged].map(([k, v]) => `${k}=${v}`).join('; ') });
}

/** The session cookie header for a host, or '' when the phone has not earned one (or it has expired). */
export function sessionCookieHeader(urlOrHost: string): string {
  const host = urlOrHost.includes('://') ? hostOfUrl(urlOrHost) : String(urlOrHost || '').toLowerCase();
  const hit = sessions.get(host);
  if (!hit) return '';
  if (now() - hit.at >= SESSION_TTL_MS) { sessions.delete(host); return ''; }
  return hit.cookie;
}

/** Test seam. */
export function __clearHostSessions(): void { sessions.clear(); }

const SECRET = String(process.env.T1S_EGRESS_SECRET || 't1s-device-egress-v1');

function deviceId(deviceKey: string): string {
  return createHmac('sha256', SECRET).update(String(deviceKey)).digest('hex').slice(0, 32);
}

function now(): number { return Date.now(); }

/**
 * Recipe id a PHONE harvest banks under. Deliberately separate from the local-browser recipes (`mmt_hotels` etc.) so a
 * failed local harvest can never overwrite what a real device won.
 */
export const harvestRecipeId = (host: string): string => `devharvest:${String(host || '').toLowerCase()}`;

/** What the pool has actually banked, for /api/egress/stats — proof the harvest path is working, not a promise. */
const harvestBanked: Array<{ host: string; at: number; requests: number }> = [];
export function harvestStatus(): { banked: Array<{ host: string; at: number; requests: number }>; capableHosts: number } {
  return { banked: harvestBanked.slice(-20), capableHosts: [...devices.values()].filter((d) => d.optIn && d.webview).length };
}

function eligible(d: DeviceRecord, host: string, kind: 'fetch' | 'render' | 'harvest' = 'fetch'): boolean {
  if (!d.optIn) return false;
  if (kind === 'render' || kind === 'harvest') {
    if (!d.webview) return false;
    if (d.battery !== null && d.battery < RENDER_BATTERY_FLOOR) return false;
    if (now() - d.hourStartedAt > 3_600_000) { d.hourStartedAt = now(); d.rendersThisHour = 0; }
    if (d.rendersThisHour >= RENDER_HOURLY_CAP) return false;
  }
  if (now() - d.lastSeen > DEVICE_TTL_MS) return false;
  if (!d.wifi) return false;
  if (d.battery !== null && d.battery < 20) return false;
  if (d.cooldownUntil > now()) return false;
  if (now() - d.hourStartedAt > 3_600_000) { d.hourStartedAt = now(); d.jobsThisHour = 0; }
  if (d.jobsThisHour >= DEVICE_HOURLY_CAP) return false;
  // Never ask the same phone twice in a row for the same host: that is what makes the pool rotate.
  if (d.lastHost === host && now() - d.lastJobAt < 30_000) return false;
  return true;
}

export function registerDevice(hello: DeviceHello): { deviceId: string; token: string; eligible: boolean; poolSize: number } {
  const key = String(hello?.deviceKey || '').trim();
  if (key.length < 8) throw new Error('deviceKey required');
  const id = deviceId(key);
  const prev = devices.get(id);
  const rec: DeviceRecord = prev || {
    id, lastSeen: now(), wifi: false, battery: null, appVersion: '', optIn: false,
    jobs: 0, ok: 0, fail: 0, lastJobAt: 0, lastHost: '', cooldownUntil: 0,
    jobsThisHour: 0, hourStartedAt: now(), webview: false, renders: 0, rendersThisHour: 0,
  };
  rec.lastSeen = now();
  rec.wifi = hello.wifi === true;
  rec.battery = typeof hello.battery === 'number' ? hello.battery : null;
  rec.appVersion = String(hello.appVersion || rec.appVersion || '').slice(0, 24);
  rec.optIn = hello.optIn === true;
  rec.webview = hello.webview === true;
  devices.set(id, rec);
  return { deviceId: id, token: tokenFor(id), eligible: eligible(rec, ''), poolSize: devices.size };
}

/** The device's own bearer, so a result can only be reported for a job that device was given. */
export function tokenFor(id: string): string {
  return createHmac('sha256', SECRET).update(`tok:${id}`).digest('hex').slice(0, 40);
}

export function verifyDeviceToken(id: string, token: string): boolean {
  try {
    const a = Buffer.from(tokenFor(id));
    const b = Buffer.from(String(token || ''));
    return a.length === b.length && timingSafeEqual(a, b);
  } catch { return false; }
}

/** Queue one job and hand it to the best device. Returns the job id, or null when the URL is not ours to fetch. */
export function enqueueJob(
  url: string,
  opts: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; kind?: 'fetch' | 'render' | 'harvest'; waitMs?: number; want?: string[] } = {},
): string | null {
  if (!hostAllowed(url)) return null;
  if (jobs.size >= MAX_QUEUE) {
    // Drop the oldest expired job rather than growing without bound.
    for (const [id, j] of jobs) if (j.state === 'expired' || j.state === 'done') { jobs.delete(id); break; }
    if (jobs.size >= MAX_QUEUE) return null;
  }
  const host = new URL(url).hostname.toLowerCase();
  const kind: 'fetch' | 'render' | 'harvest' = opts.kind === 'render' ? 'render' : opts.kind === 'harvest' ? 'harvest' : 'fetch';
  const job: DeviceJob = {
    id: randomUUID(),
    kind,
    ...(kind === 'render' || kind === 'harvest' ? { waitMs: Math.max(1_500, Math.min(Number(opts.waitMs) || 6_000, 15_000)) } : {}),
    ...(kind === 'harvest' ? { want: (opts.want || []).map((w) => String(w).toLowerCase()).slice(0, 8) } : {}),
    url, host,
    method: opts.method === 'POST' ? 'POST' : 'GET',
    headers: opts.headers || {},
    body: opts.body,
    createdAt: now(),
    expiresAt: now() + JOB_TTL_MS,
    claimedBy: null,
    state: 'queued',
  };
  jobs.set(job.id, job);
  dispatch(job);
  return job.id;
}

/** Give a queued job to the healthiest idle device (least recently used, best success rate). */
function dispatch(job: DeviceJob): void {
  const candidates = [...devices.values()].filter((d) => eligible(d, job.host, job.kind));
  if (!candidates.length) return;
  candidates.sort((a, b) => {
    const rateA = a.jobs ? a.ok / a.jobs : 1;
    const rateB = b.jobs ? b.ok / b.jobs : 1;
    if (Math.abs(rateA - rateB) > 0.25) return rateB - rateA;
    return a.lastJobAt - b.lastJobAt;
  });
  const chosen = candidates[0];
  job.state = 'claimed';
  job.claimedBy = chosen.id;
  chosen.lastJobAt = now();
  chosen.lastHost = job.host;
  chosen.jobsThisHour += 1;
  if (job.kind === 'render' || job.kind === 'harvest') { chosen.rendersThisHour += 1; chosen.renders += 1; }
  const waiting = waiters.get(chosen.id);
  if (waiting && waiting.length) {
    const resolve = waiting.shift()!;
    waiters.set(chosen.id, waiting);
    resolve(job);
  }
}

/**
 * Long-poll for work. Resolves with a job the moment one is dispatched to this device, or with null on timeout.
 * A phone only ever calls this while the app is in the foreground and the user has left the toggle on.
 */
export function pollJob(id: string, maxWaitMs = 12_000): Promise<DeviceJob | null> {
  const rec = devices.get(id);
  if (!rec || !rec.optIn) return Promise.resolve(null);
  rec.lastSeen = now();
  // A job already sitting with this device (claim lost on the wire) is handed back first.
  for (const job of jobs.values()) {
    if (job.state === 'claimed' && job.claimedBy === id && job.expiresAt > now()) return Promise.resolve(job);
  }
  return new Promise((resolve) => {
    const list = waiters.get(id) || [];
    const timer = setTimeout(() => {
      const cur = waiters.get(id) || [];
      waiters.set(id, cur.filter((fn) => fn !== done));
      resolve(null);
    }, Math.max(1_000, Math.min(maxWaitMs, 20_000)));
    const done = (job: DeviceJob | null) => { clearTimeout(timer); resolve(job); };
    list.push(done);
    waiters.set(id, list);
  });
}

export interface DeviceHarvestPayload {
  /** The XHR/fetch calls the page made, in the shape the recipe vault already replays. */
  requests?: Array<{ url?: string; method?: string; status?: number; contentType?: string; headers?: Record<string, string>; postData?: string; body?: string; keys?: string[] }>;
  cookies?: Record<string, string>;
  userAgent?: string;
}

export function completeJob(
  id: string,
  jobId: string,
  out: { status: number; body?: string; contentType?: string; error?: string; tookMs?: number; headers?: Record<string, string>; harvest?: DeviceHarvestPayload },
): boolean {
  const job = jobs.get(String(jobId));
  if (!job || job.claimedBy !== id) return false;
  job.state = 'done';
  jobs.delete(job.id);
  const rec = devices.get(id);
  if (rec) {
    rec.lastSeen = now();
    rec.jobs += 1;
    const ok = !out.error && Number(out.status) > 0 && Number(out.status) < 500;
    if (ok) rec.ok += 1; else { rec.fail += 1; rec.cooldownUntil = now() + 60_000; }
  }
  // A harvest result is a RECIPE, not a page: bank it so curl_cffi can replay the seller's own endpoint for every
  // later search. Nothing is banked when the phone saw no data endpoint — an empty recipe would only pretend.
  if (job.kind === 'harvest') {
    const h = out.harvest || {};
    const requests = (h.requests || []).filter((r) => r && typeof r.url === 'string' && /^https:\/\//i.test(r.url));
    if (requests.length) {
      try {
        putRecipe(harvestRecipeId(job.host), {
          id: harvestRecipeId(job.host),
          host: job.host,
          pageUrl: job.url,
          capturedAt: now(),
          userAgent: h.userAgent,
          cookies: h.cookies || {},
          requests: requests.map((r) => ({
            url: String(r.url),
            method: String(r.method || 'GET').toUpperCase(),
            status: Number(r.status) || 200,
            contentType: String(r.contentType || ''),
            headers: r.headers || {},
            postData: String(r.postData || ''),
            bodyLen: String(r.body || '').length,
            score: 0,
            sample: '',
            keys: r.keys || [],
          })),
        });
        harvestBanked.push({ host: job.host, at: now(), requests: requests.length });
      } catch { /* vault unavailable: the caller simply re-requests a harvest next time */ }
    }
    const harvestWaiter = results.get(job.id);
    if (harvestWaiter) { clearTimeout(harvestWaiter.timer); results.delete(job.id); harvestWaiter.resolve({ status: 200, body: '', contentType: '', tookMs: 0, headers: {} }); }
    return true;
  }

  const waiter = results.get(job.id);
  if (!waiter) return true;
  clearTimeout(waiter.timer);
  results.delete(job.id);
  if (out.error || !out.body || Number(out.status) >= 500) { waiter.resolve(null); return true; }
  const body = String(out.body);
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) { waiter.resolve(null); return true; }
  // The cookie the phone earned for this host is kept, so the next request does not have to win the gate again.
  const headers = out.headers && typeof out.headers === 'object' ? out.headers : {};
  const setCookie = headers['set-cookie'] || headers['Set-Cookie'] || headers['cookie'] || headers['Cookie'];
  if (setCookie) rememberHostSession(job.url, setCookie as any);
  waiter.resolve({
    status: Number(out.status),
    body,
    contentType: String(out.contentType || ''),
    tookMs: Number(out.tookMs) || 0,
    headers,
  });
  return true;
}

/**
 * The call the rest of the app makes. Resolves with the device's response, or null when the pool could not serve it
 * in time — in which case the caller's ladder simply moves to the next rung.
 */
export function deviceEgressFetch(
  url: string,
  opts: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {},
): Promise<DeviceResult | null> {
  const timeoutMs = Math.max(3_000, Math.min(Number(opts.timeoutMs) || 12_000, 20_000));
  if (!devices.size) return Promise.resolve(null);
  // A session the pool already holds for this host rides along, so the phone does not repeat a solved challenge.
  const session = sessionCookieHeader(url);
  const withSession = session ? { ...opts, headers: { ...(opts.headers || {}), cookie: session } } : opts;
  const jobId = enqueueJob(url, withSession);
  if (!jobId) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      results.delete(jobId);
      jobs.delete(jobId);
      resolve(null);
    }, timeoutMs);
    results.set(jobId, { resolve, timer });
  });
}

/** Cheap check for the ladder: is there any device that could serve this host right now? */
export function deviceEgressAvailable(host?: string): boolean {
  const h = String(host || '').toLowerCase();
  return [...devices.values()].some((d) => eligible(d, h, 'fetch'));
}

/**
 * Is there a phone that can RENDER this host right now? Booking.com and Trip.com answer a plain fetch with a JS
 * challenge (measured 8 Dec: DataDome 202 + a shell); their data only exists after the page's own scripts run. A real
 * phone — real device, real residential IP, real WebView — is the one place that challenge is meant to be solved, so
 * the render is done there and only the finished DOM comes back to us.
 */
/**
 * Is the pool real - i.e. does at least one phone exist that has agreed to help and is still checking in?
 * Deliberately broader than deviceEgressAvailable: eligibility flickers for 30s after every job (rotation) and the
 * moment a phone leaves the foreground, so selection must not ride on that instant. A device that never opted in
 * still does not count, because it can never answer a job.
 */
export function devicePoolHasOptedIn(): boolean {
  return [...devices.values()].some((d) => d.optIn && now() - d.lastSeen <= DEVICE_TTL_MS);
}

export function deviceRenderAvailable(host?: string): boolean {
  const h = String(host || '').toLowerCase();
  return [...devices.values()].some((d) => eligible(d, h, 'render'));
}

/**
 * Ask a phone to render a page and hand back the DOM. Resolves null when no capable phone is online or nothing came
 * back in time — the caller's ladder then moves on. Same honesty rules as the fetch path: no invention, no retries.
 */
export function deviceRenderFetch(
  url: string,
  opts: { waitMs?: number; timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<DeviceResult | null> {
  const waitMs = Math.max(1_500, Math.min(Number(opts.waitMs) || 6_000, 12_000));
  // A render needs the page load plus the settle wait, so its deadline is that much longer than a fetch.
  const timeoutMs = Math.max(8_000, Math.min(Number(opts.timeoutMs) || waitMs + 10_000, 25_000));
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  // Check BEFORE queueing: the new job marks the phone as "just served this host", which the rotation rule then
  // treats as busy for 30 s. Asking afterwards would cancel the job we just created.
  if (!deviceRenderAvailable(host)) return Promise.resolve(null);
  const jobId = enqueueJob(url, { kind: 'render', waitMs, headers: opts.headers });
  if (!jobId) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      results.delete(jobId);
      jobs.delete(jobId);
      resolve(null);
    }, timeoutMs);
    results.set(jobId, { resolve, timer });
  });
}

export function devicePoolStatus(): {
  devices: number; eligible: number; queued: number; claimed: number;
  jobsServed: number; okRate: number; renderCapable: number; rendersServed: number;
  topHosts: Array<{ host: string; jobs: number }>;
} {
  const all = [...devices.values()];
  const hosts = new Map<string, number>();
  for (const d of all) if (d.lastHost) hosts.set(d.lastHost, (hosts.get(d.lastHost) || 0) + d.jobs);
  const jobsTotal = all.reduce((s, d) => s + d.jobs, 0);
  const okTotal = all.reduce((s, d) => s + d.ok, 0);
  let queued = 0, claimed = 0;
  for (const j of jobs.values()) { if (j.state === 'queued') queued += 1; else if (j.state === 'claimed') claimed += 1; }
  return {
    devices: all.length,
    eligible: all.filter((d) => eligible(d, '', 'fetch')).length,
    queued, claimed,
    jobsServed: jobsTotal,
    okRate: jobsTotal ? Math.round((okTotal / jobsTotal) * 100) / 100 : 0,
    renderCapable: all.filter((d) => d.webview && d.optIn).length,
    rendersServed: all.reduce((s, d) => s + d.renders, 0),
    topHosts: [...hosts.entries()].map(([host, n]) => ({ host, jobs: n })).sort((a, b) => b.jobs - a.jobs).slice(0, 5),
  };
}

/** Test/maintenance hook: forget devices and jobs (never used in a request path). */
export function resetDevicePool(): void {
  devices.clear(); jobs.clear(); waiters.clear();
  for (const w of results.values()) clearTimeout(w.timer);
  results.clear();
}


/**
 * Is a phone online that could HARVEST this host right now (load the page in a WebView and hand back its data
 * endpoints)? Same capability as a render, which is why it shares the render budget.
 */
export function deviceHarvestAvailable(host?: string): boolean {
  const h = String(host || '').toLowerCase();
  return [...devices.values()].some((d) => eligible(d, h, 'harvest'));
}

/**
 * Ask a phone to harvest a seller's data endpoint and bank it as a replayable recipe.
 *
 * This is the answer to "worker aisa bna dete ki DataDome/Akamai rok hi naa ske": the phone is the client those edges
 * are built to serve, so it wins the challenge ONCE; every later search replays the endpoint it captured with
 * curl_cffi and no browser at all. Resolves the banked recipe, or null when no phone could serve it in time.
 */
export async function requestDeviceHarvest(
  url: string,
  want: string[],
  opts: { waitMs?: number; timeoutMs?: number; maxAgeMs?: number } = {},
): Promise<EndpointRecipeLike | null> {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  const id = harvestRecipeId(host);
  // A recipe the edge has already revoked must not be handed back as if it were fresh: age is the only signal we have
  // locally, and a stale one would be replayed, refused and dropped on every single search.
  const maxAge = Math.max(60_000, Number(opts.maxAgeMs) || 45 * 60_000);
  const existing = getRecipe(id);
  if (existing && now() - Number((existing as any).capturedAt || 0) < maxAge) return existing as EndpointRecipeLike;
  if (!deviceHarvestAvailable(host)) return null;
  const waitMs = Math.max(3_000, Math.min(Number(opts.waitMs) || 9_000, 15_000));
  const timeoutMs = Math.max(10_000, Math.min(Number(opts.timeoutMs) || waitMs + 12_000, 30_000));
  const jobId = enqueueJob(url, { kind: 'harvest', waitMs, want });
  if (!jobId) return null;
  const started = now();
  return await new Promise((resolve) => {
    const tick = setInterval(() => {
      const recipe = getRecipe(id);
      if (recipe) { clearInterval(tick); resolve(recipe as EndpointRecipeLike); return; }
      if (now() - started > timeoutMs) { clearInterval(tick); jobs.delete(jobId); resolve(null); }
    }, 500);
  });
}

/** Minimal shape this module needs from a banked recipe (kept local so the pool never imports the vault's types). */
export interface EndpointRecipeLike {
  id: string;
  host: string;
  pageUrl: string;
  capturedAt: number;
  cookies: Record<string, string>;
  requests: Array<{ url: string; method: string; headers: Record<string, string>; postData?: string; keys?: string[]; status?: number; contentType?: string }>;
}
