/**
 * IMAGE FAST LANE (owner 4 Dec: "app mai images v jldi ni aa raha").
 *
 * Rows point straight at a dozen publisher CDNs (Amazon media, Myntra assets, hotel CDNs, movie posters).
 * On a phone each one means a cold DNS + TLS handshake to a different host, many rate-limit or geo-throttle,
 * and several serve multi-hundred-KB originals for a 120px card. The JSON arrives in 2s but the card sits
 * blank for seconds afterwards.
 *
 * This is a small, honest proxy: the same origin the app already talks to (one warm connection), one shared
 * cache, immutable cache headers so the browser and the edge never ask twice, and a redirect to the original
 * whenever anything goes wrong, so an image can never become MORE broken than it already was.
 */
import type { Request, Response } from 'express';

const MAX_BYTES = 6 * 1024 * 1024;
const CACHE_MAX_ENTRIES = 600;
const CACHE_MAX_BYTES = 60 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 6000;

interface Entry { body: Buffer; type: string; at: number }
const cache = new Map<string, Entry>();
let cacheBytes = 0;

/** Private, loopback and metadata hosts are never fetched (the URL comes from a third-party listing). */
function blockedHost(host: string): boolean {
  const h = host.toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168)) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

export function isProxyableImage(url: unknown): url is string {
  const s = String(url || '').trim();
  if (!/^https?:\/\//i.test(s) || s.length > 1800) return false;
  if (s.includes('/api/img?')) return false;
  try {
    const u = new URL(s);
    return !blockedHost(u.hostname);
  } catch { return false; }
}

const PUBLIC_BASE = () => String(process.env.T1S_PUBLIC_BASE || 'https://www.try1second.com').replace(/\/$/, '');

/** Rewrite a remote image to the proxy. Anything unexpected is returned untouched. */
export function proxiedImage(url: unknown, width = 480): string {
  const raw = String(url || '').trim();
  if (!isProxyableImage(raw)) return raw;
  return `${PUBLIC_BASE()}/api/img?u=${encodeURIComponent(raw)}&w=${Math.max(64, Math.min(1600, Math.round(width)))}`;
}

function remember(key: string, entry: Entry): void {
  const prev = cache.get(key);
  if (prev) cacheBytes -= prev.body.length;
  cache.set(key, entry);
  cacheBytes += entry.body.length;
  while (cache.size > CACHE_MAX_ENTRIES || cacheBytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value as string | undefined;
    if (!oldest) break;
    const gone = cache.get(oldest);
    cache.delete(oldest);
    if (gone) cacheBytes -= gone.body.length;
  }
}

/** GET /api/img?u=<encoded remote url>&w=<width> */
export async function handleImageProxy(req: Request, res: Response): Promise<void> {
  const target = String(req.query.u || '');
  if (!isProxyableImage(target)) { res.status(400).end(); return; }
  const hit = cache.get(target);
  if (hit) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Content-Type', hit.type);
    res.setHeader('X-Img-Cache', 'hit');
    res.end(hit.body);
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const upstream = await fetch(target, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        // Several CDNs 403 an unknown agent or a missing referer, so send a browser-like pair.
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        Referer: new URL(target).origin + '/',
      },
    });
    const type = String(upstream.headers.get('content-type') || '');
    if (!upstream.ok || !type.startsWith('image/')) { res.redirect(302, target); return; }
    const len = Number(upstream.headers.get('content-length') || 0);
    if (len > MAX_BYTES) { res.redirect(302, target); return; }
    const body = Buffer.from(await upstream.arrayBuffer());
    if (!body.length || body.length > MAX_BYTES) { res.redirect(302, target); return; }
    remember(target, { body, type, at: Date.now() });
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Content-Type', type);
    res.setHeader('X-Img-Cache', 'miss');
    res.end(body);
  } catch {
    // Slow or hostile CDN: hand the browser the original URL rather than a broken image.
    if (!res.headersSent) res.redirect(302, target);
  } finally {
    clearTimeout(timer);
  }
}

export function imageProxyStats() {
  return { entries: cache.size, bytes: cacheBytes };
}
