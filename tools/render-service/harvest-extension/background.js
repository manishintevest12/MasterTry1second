/**
 * CDP-FREE endpoint harvester.
 *
 * WHY THIS EXISTS (owner 24 Nov: "playwright stealth, puppeteer ... phir ye pakre kaise jaa rahe hai"):
 * measured 8 Dec 2026 — Booking.com hands 343 property cards to a real Chrome and a JS-only shell (0 cards) to the
 * same page driven by Playwright, headless OR headed under Xvfb, even with a warmed profile. What it detects is the
 * automation channel itself (CDP), not the rendering. An extension is not CDP: it observes with chrome.webRequest,
 * which is an ordinary browser API.
 *
 * It records only what the replay needs — the request URL, method, headers and post body — never the response body
 * (webRequest cannot read one, and the replay fetches that itself). Cookies come from chrome.cookies.
 */
const ENDPOINT = 'http://127.0.0.1:__PORT__/harvest/ingest';
const TOKEN = '__TOKEN__';
const WANT = __WANT__;

const seen = new Set();
const out = [];

function interesting(url, type) {
  if (type !== 'xmlhttprequest' && type !== 'fetch') return false;
  if (WANT.length === 0) return true;
  return WANT.some((w) => String(url).toLowerCase().includes(String(w).toLowerCase()));
}

function send(payload) {
  try {
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-harvest-token': TOKEN },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch (_) { /* the service may already be gone */ }
}

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (!interesting(d.url, d.type)) return;
    const key = `${d.method} ${d.url}`;
    if (seen.has(key)) return;
    seen.add(key);
    send({ kind: 'request', url: d.url, method: d.method, postData: d.requestBody ? JSON.stringify(d.requestBody).slice(0, 2000) : '' });
  },
  { urls: ['<all_urls>'] },
);

chrome.webRequest.onBeforeSendHeaders.addListener(
  (d) => {
    if (!interesting(d.url, d.type)) return;
    const headers = {};
    for (const h of d.requestHeaders || []) headers[h.name] = h.value;
    send({ kind: 'headers', url: d.url, method: d.method, headers });
  },
  { urls: ['<all_urls>'] },
  ['requestHeaders', 'extraHeaders'],
);

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (!interesting(d.url, d.type)) return;
    const ct = (d.responseHeaders || []).find((h) => String(h.name).toLowerCase() === 'content-type');
    send({ kind: 'response', url: d.url, method: d.method, status: d.statusCode, contentType: ct ? ct.value : '' });
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders'],
);

// Cookies are the credential the edge actually accepted — hand them to the replay.
async function pushCookies() {
  try {
    const cookies = await chrome.cookies.getAll({});
    const jar = {};
    for (const c of cookies) jar[c.name] = c.value;
    send({ kind: 'cookies', cookies: jar, count: cookies.length });
  } catch (_) { /* ignore */ }
}
pushCookies();
setInterval(pushCookies, 4000);
