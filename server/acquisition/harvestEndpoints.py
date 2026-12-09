#!/usr/bin/env python3
"""
Endpoint harvester (Try1Second) — Playwright stealth, one page, JSON endpoints out.

WHY THIS EXISTS (owner 30 Nov 2026: "playwright stealth se endpoint nikal kr curl_cffi
ko de jiss se live milta rahe, data pura real time chahiye"):

in.bookmyshow.com sits behind Cloudflare bot management. A plain HTTPS call — even with
curl_cffi's perfect Chrome TLS fingerprint — gets a 403 "Attention Required" because the
edge also wants a JS-executed browser behind the request (cf_clearance + __cf_bm). The
reverse is also true: the browser can load the page, but driving a browser per city per
movie is far too slow for a 2-second answer.

So the work is split, and only the slow half touches a browser:

  1. HARVEST (this file, rare): a stealth Chromium opens the real page once, records the
     JSON endpoints the page itself calls, and exports the browser's cookies. The result is
     a "recipe" — endpoint URLs + the headers/cookies the site accepted.
  2. REPLAY (server/acquisition/endpointRecipe.ts, hot path): curl_cffi re-issues those
     same endpoint calls with the recipe's cookies. Milliseconds, no browser, real live data.

Contract (one JSON request on stdin, one JSON response on stdout):

  {"url": "https://in.bookmyshow.com/movies/hyderabad",
   "maxMs": 25000,                    # hard cap on the whole harvest
   "want": ["showtime", "session"],   # substrings that make an endpoint interesting
   "click": {"selector": "...", "maxClicks": 1},   # optional: enter the flow that loads prices
   "headless": true}

  {"ok": true, "blocked": false, "title": "...", "finalUrl": "...",
   "cookies": {"cf_clearance": "...", ...},
   "requests": [{"url", "method", "status", "contentType", "headers", "postData",
                 "bodyLen", "sample", "keys": [...]}]}

Honesty rules (unchanged, owner policy):
  * A Cloudflare/WAF block page is reported as blocked=true. We never solve a CAPTCHA,
    never retry a challenge, and never fabricate a payload.
  * A missing Playwright/Chromium is CAPABILITY_UNAVAILABLE, not a silent empty result.

Run `harvestEndpoints.py --probe` to check capability without harvesting.
"""
import json
import os
import re
import sys

MAX_REQUESTS = 40          # keep the recipe small enough to cache and re-read
MAX_BODY_KEEP = 400_000    # bytes of a single payload kept for shape inspection
SAMPLE_CHARS = 600         # first N chars of a payload echoed back for the field-map
BLOCK_MARKERS = (
    "attention required",
    "just a moment",
    "cf-browser-verification",
    "checking your browser",
    "access denied",
    "/cdn-cgi/challenge-platform",
    "captcha",
)

# Cookies that carry the edge's clearance. The rest are noise for a replay.
KEEP_COOKIE = re.compile(r"(cf_clearance|__cf_bm|_cfuvid|bms|ak_bmsc|bm_sv|incap_ses|visid_incap)", re.I)


def _out(payload):
    sys.stdout.write(json.dumps(payload))
    sys.stdout.flush()


def probe():
    """Capability check: is Playwright importable and is a Chromium binary present?"""
    try:
        from playwright.sync_api import sync_playwright
    except Exception as exc:
        return _out({"ok": False, "playwright": False, "error": str(exc)[:200]})
    try:
        with sync_playwright() as p:
            path = p.chromium.executable_path
            exists = bool(path) and os.path.exists(path)
        return _out({"ok": bool(exists), "playwright": True, "chromium": path, "chromiumPresent": exists})
    except Exception as exc:
        return _out({"ok": False, "playwright": True, "error": str(exc)[:200]})


STEALTH_JS = """
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
Object.defineProperty(navigator, 'languages', { get: () => ['en-IN', 'en-US', 'en'] });
Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
window.chrome = window.chrome || { runtime: {}, app: { isInstalled: false } };
const _query = navigator.permissions && navigator.permissions.query;
if (_query) {
  navigator.permissions.query = (p) => (
    p && p.name === 'notifications'
      ? Promise.resolve({ state: Notification.permission })
      : _query.call(navigator.permissions, p)
  );
}
try {
  const getParameter = WebGLRenderingContext.prototype.getParameter;
  WebGLRenderingContext.prototype.getParameter = function (p) {
    if (p === 37445) return 'Intel Inc.';
    if (p === 37446) return 'Intel Iris OpenGL Engine';
    return getParameter.call(this, p);
  };
} catch (e) {}
"""


def looks_blocked(status, title, html):
    if status in (403, 429, 503) and not html:
        return True
    low = (title or "").lower()
    if any(m in low for m in BLOCK_MARKERS):
        return True
    head = (html or "")[:4000].lower()
    return any(m in head for m in BLOCK_MARKERS)


def harvest(req):
    try:
        from playwright.sync_api import sync_playwright
    except Exception as exc:
        return _out({"ok": False, "error": "capability_unavailable: playwright not installed (%s)" % str(exc)[:120]})

    url = str(req.get("url") or "")
    if not url.startswith("https://"):
        return _out({"ok": False, "error": "only https urls allowed"})
    max_ms = int(req.get("maxMs") or 25_000)
    want = [str(w).lower() for w in (req.get("want") or []) if str(w).strip()]
    click = req.get("click") or {}
    headless = bool(req.get("headless", True))

    seen = set()
    hits = []

    def interesting(ct, body):
        if not body or len(body) < 120:
            return False
        if "json" not in ct and not body.lstrip().startswith(("{", "[")):
            return False
        if len(body) > 8_000_000:
            return False
        return True

    def score(u, body):
        low = u.lower()
        s = 0
        for w in want:
            if w in low:
                s += 10
        for key in ("showtime", "session", "show", "price", "seat", "cinema", "venue"):
            if key in low:
                s += 2
            if key in body[:20_000].lower():
                s += 1
        return s

    def on_response(resp):
        try:
            if resp.status != 200:
                return
            ct = ((resp.headers or {}).get("content-type") or "").lower()
            if "json" not in ct and "javascript" not in ct:
                return
            body = resp.text()
            if not interesting(ct, body):
                return
            key = resp.url.split("?")[0]
            if key in seen:
                return
            seen.add(key)
            sc = score(resp.url, body)
            if sc <= 0:
                return
            req_headers = {}
            try:
                req_headers = dict(resp.request.headers or {})
            except Exception:
                pass
            # Keep every header the page actually sent EXCEPT the ones curl_cffi must own
            # (transport/framing) or that belong to the browser's own origin model. The
            # first version kept a small whitelist and lost `x-guest-token` — District's
            # gateway then answered 401 "Access token not found", because that token IS the
            # auth. A custom/app header is exactly what makes a replay work, so it is kept.
            NOISE = {
                "host", "connection", "content-length", "accept-encoding", "cookie",
                "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site", "sec-fetch-user",
                "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform",
                "user-agent", "priority",
            }
            keep = {}
            for k, v in req_headers.items():
                lk = k.lower()
                if lk in NOISE or lk.startswith("sec-") or lk.startswith(":"):
                    continue
                if lk == "referer":
                    continue  # the replay sets its own Referer for the endpoint's host
                keep[k] = v
            hits.append({
                "url": resp.url,
                "method": (resp.request.method or "GET").upper(),
                "status": resp.status,
                "contentType": ct,
                "headers": keep,
                "postData": (resp.request.post_data or "")[:4000],
                "bodyLen": len(body),
                "score": sc,
                "sample": body[:SAMPLE_CHARS],
                "body": body[:MAX_BODY_KEEP],
                "keys": sorted(set(re.findall(r'"([a-zA-Z][a-zA-Z0-9_]{2,30})"\s*:', body[:60_000])))[:60],
            })
        except Exception:
            return

    browser = None
    try:
        with sync_playwright() as p:
            launch_args = [
                "--no-sandbox",
                "--disable-dev-shm-usage",
                "--disable-blink-features=AutomationControlled",
                "--disable-features=IsolateOrigins,site-per-process",
            ]
            try:
                browser = p.chromium.launch(channel="chromium", headless=headless, args=launch_args)
            except Exception:
                # MEASURED 9 Dec: on this host (and on the VPS) Playwright's bundled browser is NOT installed, so the
                # harvest died with "Executable doesn't exist at /root/.cache/ms-playwright/..." and the endpoint rung
                # silently produced nothing for every seller. The system Chrome IS installed, so use it by channel
                # before giving up on a bare launch.
                try:
                    browser = p.chromium.launch(channel="chrome", headless=headless, args=launch_args)
                except Exception:
                    browser = p.chromium.launch(headless=headless, args=launch_args)
            ctx = browser.new_context(
                user_agent=("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
                viewport={"width": 1366, "height": 900},
                locale="en-IN",
                timezone_id="Asia/Kolkata",
                extra_http_headers={"Accept-Language": "en-IN,en;q=0.9"},
            )
            ctx.add_init_script(STEALTH_JS)
            page = ctx.new_page()
            page.on("response", on_response)
            resp = page.goto(url, wait_until="domcontentloaded", timeout=min(45_000, max_ms))
            status = resp.status if resp else 0
            page.wait_for_timeout(2500)
            title = ""
            html = ""
            try:
                title = page.title()
                html = page.content()[:20_000]
            except Exception:
                pass
            if looks_blocked(status, title, html):
                cookies = {c["name"]: c["value"] for c in ctx.cookies() if KEEP_COOKIE.search(c["name"])}
                return _out({
                    "ok": False,
                    "blocked": True,
                    "status": status,
                    "title": title[:120],
                    "finalUrl": page.url,
                    "cookies": cookies,
                    "error": "edge block page (HTTP %s): the request was refused before any data endpoint ran" % status,
                })
            # Optional: enter the flow that actually loads the priced payload (a show's seat map).
            sel = str(click.get("selector") or "").strip()
            clicks = int(click.get("maxClicks") or 0)
            if sel and clicks > 0:
                for _ in range(min(clicks, 3)):
                    try:
                        page.locator(sel).first.click(timeout=6000)
                        page.wait_for_timeout(3000)
                    except Exception:
                        break
            page.wait_for_timeout(1200)
            cookies = {c["name"]: c["value"] for c in ctx.cookies() if KEEP_COOKIE.search(c["name"])}
            ua = page.evaluate("navigator.userAgent")
            hits.sort(key=lambda h: h["score"], reverse=True)
            top = hits[:MAX_REQUESTS]
            for h in top:
                h.pop("body", None)
            return _out({
                "ok": True,
                "blocked": False,
                "status": status,
                "title": title[:120],
                "finalUrl": page.url,
                "userAgent": ua,
                "cookies": cookies,
                "requests": top,
            })
    except Exception as exc:
        return _out({"ok": False, "error": "%s: %s" % (type(exc).__name__, str(exc)[:200])})
    finally:
        try:
            if browser:
                browser.close()
        except Exception:
            pass


def main():
    if "--probe" in sys.argv:
        return probe()
    raw = sys.stdin.read() or "{}"
    try:
        req = json.loads(raw)
    except Exception as exc:
        return _out({"ok": False, "error": "bad request json: %s" % exc})
    return harvest(req)


if __name__ == "__main__":
    main()
