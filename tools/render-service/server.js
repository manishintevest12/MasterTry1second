/**
 * Try1Second render service — our own "scraper API" (owner 23 Nov: "scrapper api charge krega hume apna scrapper
 * api jaisa kaam chaiye").
 *
 * One job: take a URL, load it in a real headless Chromium from this host's IP, and return the rendered HTML. That
 * is exactly what a paid per-call proxy (ScraperAPI) sells, and it is ~150 lines to run ourselves. The app calls it
 * through the rescue ladder's 'own' rung (T1S_RENDER_URL + T1S_RENDER_TOKEN), before the paid rung, so Goibibo and
 * Booking.com pages come back without a subscription.
 *
 * Deploy: any ₹300/mo VPS, a Fly/Railway free instance, or Docker (see README.md). Cloudflare Browser Rendering is
 * supported instead of this service (CF_ACCOUNT_ID + CF_BROWSER_TOKEN) when no server is wanted at all.
 *
 * Security: bearer token required, private/loopback hosts refused (SSRF), one page per request, hard timeout, and a
 * small concurrency cap so the box is never pegged.
 */
const http = require('http');const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// Playwright is only needed for /render. /harvest deliberately does NOT use it: a CDP-driven browser is exactly what
// Booking.com refuses (measured 8 Dec 2026), so requiring playwright at boot would make the honest half unavailable.
let _playwright = null;
function playwrightChromium() {
  if (!_playwright) _playwright = require('playwright');
  return _playwright.chromium;
}

const PORT = Number(process.env.PORT || 8099);
const TOKEN = String(process.env.RENDER_TOKEN || '').trim();
const MAX_CONCURRENT = Math.max(1, Number(process.env.RENDER_CONCURRENCY || 2));
const HARD_TIMEOUT_MS = Math.max(5_000, Number(process.env.RENDER_TIMEOUT_MS || 30_000));
const MAX_BYTES = Math.max(200_000, Number(process.env.RENDER_MAX_BYTES || 6_000_000));

let active = 0;
let browserPromise = null;

async function browser() {
  if (!browserPromise) {
    browserPromise = playwrightChromium().launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled'],
    });
  }
  return browserPromise;
}

/** Refuse anything that is not a public http(s) page (SSRF guard). */
function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (!/^https?:$/.test(u.protocol)) throw new Error('only http(s) urls are allowed');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('private host refused');
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) throw new Error('private host refused');
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd')) throw new Error('private host refused');
  return u.toString();
}

async function render(url, { timeoutMs, waitUntil, scroll }) {
  const started = Date.now();
  const ctx = await (await browser()).newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    viewport: { width: 1366, height: 900 },
  });
  try {
    const page = await ctx.newPage();
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      // Images and fonts cost bandwidth and never carry the prices we parse.
      if (type === 'image' || type === 'font' || type === 'media') return route.abort();
      return route.continue();
    });
    const response = await page.goto(url, { waitUntil: waitUntil || 'networkidle2', timeout: timeoutMs });
    if (scroll) {
      // Listing pages lazy-load their cards; a couple of scrolls materialise the first screenful.
      for (let i = 0; i < 3; i += 1) {
        await page.evaluate(() => window.scrollBy(0, window.innerHeight));
        await page.waitForTimeout(600);
      }
    }
    let html = await page.content();
    if (html.length > MAX_BYTES) html = html.slice(0, MAX_BYTES);
    return { status: response ? response.status() : 200, html, ms: Date.now() - started };
  } finally {
    await ctx.close().catch(() => {});
  }
}


/**
 * ---- CDP-free harvest (owner 24 Nov: "endpoints ... curl cffi ko de jiss se apna mission complete ho jaye") ----
 *
 * MEASURED 8 Dec 2026, same IP, same URL: Booking.com search returns 343 property cards to a real Chrome and a
 * JS-only shell (0 cards) to Playwright — headless, headed under Xvfb, and with a warmed persistent profile alike.
 * The tell is the automation channel (CDP), not the rendering. So the harvest here runs a REAL Chrome with a
 * persistent profile plus an extension that observes requests with chrome.webRequest (a normal browser API, not
 * CDP) and posts them back. The replay (server/acquisition/endpointRecipe.ts) then re-issues those exact calls with
 * curl_cffi and the cookies the edge accepted.
 *
 * Honest by construction: it reports what the browser really did. A block page or an empty page comes back as
 * `blocked`/zero requests; nothing is invented and no CAPTCHA is touched.
 */
const HARVEST_DIR = path.join(__dirname, 'harvest-extension');
const HARVEST_TIMEOUT_MS = Math.max(8_000, Number(process.env.HARVEST_TIMEOUT_MS || 30_000));
const HARVEST_PROFILE = String(process.env.HARVEST_PROFILE_DIR || path.join(os.tmpdir(), 't1s-harvest-profile'));
let harvestSession = null;

function chromeBin() {
  for (const c of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    try { if (fs.existsSync(c)) return c; } catch (_) { /* ignore */ }
  }
  return String(process.env.CHROME_BIN || 'google-chrome');
}

function harvestExtension(want) {
  // The extension is templated per run: its endpoint, token and the URL substrings worth recording.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1s-harvest-ext-'));
  fs.copyFileSync(path.join(HARVEST_DIR, 'manifest.json'), path.join(dir, 'manifest.json'));
  const src = fs.readFileSync(path.join(HARVEST_DIR, 'background.js'), 'utf8')
    .replace('__PORT__', String(PORT))
    .replace('__TOKEN__', harvestSession.token)
    .replace('__WANT__', JSON.stringify(want));
  fs.writeFileSync(path.join(dir, 'background.js'), src);
  return dir;
}

function startHarvest(url, want) {
  harvestSession = {
    token: `h_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    url, want, startedAt: Date.now(),
    requests: new Map(), cookies: {}, chrome: null, extDir: null,
  };
  const extDir = harvestExtension(want);
  harvestSession.extDir = extDir;
  const args = [
    '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    `--user-data-dir=${HARVEST_PROFILE}`,
    `--load-extension=${extDir}`, `--disable-extensions-except=${extDir}`,
    '--window-size=1366,900', url,
  ];
  const bin = chromeBin();
  // A real Chrome needs a display; without one, Xvfb is the display (still not CDP).
  const child = process.env.DISPLAY
    ? spawn(bin, args, { stdio: 'ignore', detached: true })
    : spawn('xvfb-run', ['-a', bin, ...args], { stdio: 'ignore', detached: true });
  child.on('error', () => { /* reported through the timeout path */ });
  harvestSession.chrome = child;
}

function stopHarvest() {
  if (!harvestSession) return;
  try { if (harvestSession.chrome) process.kill(-harvestSession.chrome.pid); } catch (_) {
    try { harvestSession.chrome && harvestSession.chrome.kill('SIGKILL'); } catch (_) { /* ignore */ }
  }
  try { fs.rmSync(harvestSession.extDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}

function ingestHarvest(payload) {
  if (!harvestSession || payload.token !== harvestSession.token) return;
  if (payload.kind === 'cookies') {
    harvestSession.cookies = { ...harvestSession.cookies, ...(payload.cookies || {}) };
    return;
  }
  const key = `${payload.method || 'GET'} ${payload.url}`;
  const cur = harvestSession.requests.get(key) || { url: payload.url, method: payload.method || 'GET', headers: {}, postData: '' };
  if (payload.kind === 'request') cur.postData = payload.postData || cur.postData;
  if (payload.kind === 'headers') cur.headers = payload.headers || cur.headers;
  if (payload.kind === 'response') { cur.status = payload.status; cur.contentType = payload.contentType; }
  harvestSession.requests.set(key, cur);
}

async function runHarvest(url, want) {
  startHarvest(url, want);
  const session = harvestSession;
  await new Promise((r) => setTimeout(r, Math.min(HARVEST_TIMEOUT_MS, Number(want.waitMs) || HARVEST_TIMEOUT_MS)));
  const requests = [...session.requests.values()].map((r) => ({
    ...r,
    json: /json/i.test(String(r.contentType || '')),
    // a JSON XHR is the only thing worth replaying
    score: (/json/i.test(String(r.contentType || '')) ? 100 : 0) + (r.postData ? 10 : 0),
  })).sort((a, b) => b.score - a.score);
  const result = {
    ok: requests.length > 0 || Object.keys(session.cookies).length > 0,
    blocked: requests.length === 0,
    url,
    cookies: session.cookies,
    requests: requests.slice(0, 25),
    tookMs: Date.now() - session.startedAt,
  };
  stopHarvest();
  harvestSession = null;
  return result;
}

const server = http.createServer((req, res) => {
  const send = (code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };
  if (req.method === 'GET' && req.url.startsWith('/health')) {
    return send(200, { ok: true, active, maxConcurrent: MAX_CONCURRENT });
  }
  // The harvest extension posts here. Its token is per-run and never the service token, so a page cannot poison a
  // running harvest without knowing the run's own nonce.
  if (req.method === 'POST' && req.url.startsWith('/harvest/ingest')) {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 200_000) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        payload.token = String(req.headers['x-harvest-token'] || '');
        ingestHarvest(payload);
      } catch (_) { /* ignore a malformed post */ }
      send(200, { ok: true });
    });
    return undefined;
  }
  // Drive one CDP-free harvest: real Chrome + persistent profile + the observing extension.
  if ((req.method === 'GET' || req.method === 'POST') && req.url.startsWith('/harvest')) {
    const qs = new URL(req.url, 'http://localhost').searchParams;
    if (TOKEN) {
      const auth = String(req.headers.authorization || '');
      const qtoken = String(qs.get('token') || '');
      if (auth !== `Bearer ${TOKEN}` && qtoken !== TOKEN) return send(401, { ok: false, error: 'unauthorized' });
    }
    const target = String(qs.get('url') || '');
    let safe;
    try { safe = assertPublicUrl(target); } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
    const want = String(qs.get('want') || '').split(',').map((w) => w.trim()).filter(Boolean);
    const waitMs = Number(qs.get('waitMs') || 0) || undefined;
    if (active >= MAX_CONCURRENT) return send(429, { ok: false, error: 'busy', active, maxConcurrent: MAX_CONCURRENT });
    active += 1;
    runHarvest(safe, Object.assign(want, { waitMs }))
      .then((out) => send(200, out))
      .catch((e) => send(500, { ok: false, error: String((e && e.message) || e) }))
      .finally(() => { active -= 1; });
    return undefined;
  }
  if (req.method !== 'POST' || !req.url.startsWith('/render')) return send(404, { ok: false, error: 'POST /render' });
  if (TOKEN) {
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${TOKEN}`) return send(401, { ok: false, error: 'unauthorized' });
  }
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 8_000) req.destroy(); });
  req.on('end', async () => {
    let payload;
    try { payload = JSON.parse(raw || '{}'); } catch { return send(400, { ok: false, error: 'invalid json' }); }
    let target;
    try { target = assertPublicUrl(String(payload.url || '')); } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
    if (active >= MAX_CONCURRENT) return send(429, { ok: false, error: 'busy', active, maxConcurrent: MAX_CONCURRENT });
    active += 1;
    try {
      const out = await render(target, {
        timeoutMs: Math.min(HARD_TIMEOUT_MS, Math.max(5_000, Number(payload.timeoutMs) || HARD_TIMEOUT_MS)),
        waitUntil: typeof payload.waitUntil === 'string' ? payload.waitUntil : 'networkidle2',
        scroll: payload.scroll !== false,
      });
      send(200, { ok: true, ...out });
    } catch (e) {
      send(502, { ok: false, error: String(e && e.message ? e.message : e).slice(0, 200) });
    } finally {
      active -= 1;
    }
  });
});

server.listen(PORT, () => console.log(`[render-service] listening on ${PORT} (concurrency ${MAX_CONCURRENT})`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    try { if (browserPromise) await (await browserPromise).close(); } catch { /* already gone */ }
    process.exit(0);
  });
}
