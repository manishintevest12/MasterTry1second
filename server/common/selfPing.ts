/**
 * Keep-alive, aimed at the layer that actually counts.
 *
 * Production log, 4 Dec 2026 13:48 IST:
 *
 *   lsnode: no request in 300 seconds, exit.
 *   {"module":"Bootstrap","message":"Shutdown requested (SIGTERM)"}
 *
 * `lsnode` is LiteSpeed's Node wrapper, which sits IN FRONT of this process. It scales the
 * app to zero after 5 idle minutes, and the next visitor pays for a full boot with their
 * request already queued behind it - which is how /api/home/showcase ends up answered
 * after 5,834 s and how cheap endpoints get 503s next to expensive ones.
 *
 * The first version of this file pinged http://127.0.0.1:<port>/api/health. That request
 * never passes through lsnode, so it could not reset the counter that kills us. The ping
 * now goes to our own PUBLIC origin, i.e. through the same edge a visitor uses, and only
 * falls back to loopback if egress is blocked.
 *
 * Interval: T1S_SELF_PING_MS (default 120 s, min 15 s). Disable with T1S_SELF_PING=0.
 * Target:   T1S_SELF_URL (default https://www.try1second.com).
 * It is a GET on our public liveness route: no DB read, no engine work, no seller traffic.
 */
import http from 'node:http';
import https from 'node:https';

const DEFAULT_INTERVAL_MS = 60_000;
/** Never fire faster than this, whatever the env says: a 1 s ping is a self-DoS. */
const MIN_INTERVAL_MS = 15_000;
const DEFAULT_PUBLIC_URL = 'https://www.try1second.com';

/** The handle this process is using, so an admin can prove the keep-alive is running. */
let current: SelfPingHandle | null = null;

export interface SelfPingHandle {
  stop(): void;
  stats(): { pings: number; failures: number; lastMs: number | null; via: 'public' | 'loopback' | 'none' };
}

/** One GET, resolved with ok/latency. Never throws, never keeps the socket open. */
function get(url: string, timeoutMs = 10_000): Promise<{ ok: boolean; ms: number }> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let mod: typeof http | typeof https = http;
    let req: http.ClientRequest;
    try {
      const u = new URL(url);
      mod = u.protocol === 'https:' ? https : http;
      req = mod.request(
        u,
        { method: 'GET', headers: { 'user-agent': 'T1S-SelfPing/1.0', accept: '*/*' }, timeout: timeoutMs },
        (res) => {
          res.resume(); // drain: we only need the request to exist, never its payload
          res.on('end', () => resolve({ ok: (res.statusCode || 0) < 500, ms: Date.now() - startedAt }));
          res.on('error', () => resolve({ ok: false, ms: Date.now() - startedAt }));
        },
      );
    } catch {
      return resolve({ ok: false, ms: Date.now() - startedAt });
    }
    req.on('timeout', () => req.destroy(new Error('self-ping timeout')));
    req.on('error', () => resolve({ ok: false, ms: Date.now() - startedAt }));
    req.end();
  });
}

export function startSelfPing(
  port: number,
  path = '/api/health',
  intervalMs = Number(process.env.T1S_SELF_PING_MS) || DEFAULT_INTERVAL_MS,
): SelfPingHandle | null {
  if (String(process.env.T1S_SELF_PING || '1') === '0') return null;

  const every = Math.max(MIN_INTERVAL_MS, Math.floor(intervalMs));
  const publicBase = (process.env.T1S_SELF_URL || DEFAULT_PUBLIC_URL).trim().replace(/\/+$/, '');
  const loopback = Number.isFinite(port) && port > 0 ? `http://127.0.0.1:${port}${path}` : '';

  let pings = 0;
  let failures = 0;
  let lastMs: number | null = null;
  let via: 'public' | 'loopback' | 'none' = 'none';
  let stopped = false;
  let lastWarnAt = 0;
  let lastInfoAt = 0;

  const warn = (msg: string) => {
    const now = Date.now();
    if (now - lastWarnAt > 10 * 60_000) {
      lastWarnAt = now;
      console.warn(`[SelfPing] ${msg}`);
    }
  };

  const ping = async (): Promise<void> => {
    if (stopped) return;
    // OWNER 4 Dec (boot log still printed "lsnode: no request in 300 seconds, exit." with the keep-alive armed):
    // a fixed URL can be answered by the CDN/edge from cache, so the request never reaches lsnode and its idle
    // timer keeps running. Every ping now carries a unique cache-buster, and BOTH rungs are tried each cycle:
    // the public one resets lsnode, the loopback one proves this process is the one being kept alive.
    const stamp = `${path}${path.includes('?') ? '&' : '?'}ping=${Date.now()}`;
    let publicOk = false;
    if (publicBase) {
      const r = await get(`${publicBase}${stamp}`);
      if (r.ok) {
        pings += 1; lastMs = r.ms; via = 'public';
        publicOk = true;
      }
    }
    if (loopback) {
      const localUrl = `${loopback}${loopback.includes('?') ? '&' : '?'}ping=${Date.now()}`;
      const r = await get(localUrl);
      if (!publicOk && r.ok) {
        pings += 1; lastMs = r.ms; via = 'loopback';
        warn(`public ping failed, keeping the process alive over loopback (${r.ms} ms)`);
      }
    }
    if (!publicOk && via !== 'loopback') {
      failures += 1;
      warn('keep-alive failed on both the public origin and loopback');
    }
    // Proof of life in the host log, once every 10 minutes: the exact target and outcome.
    const now = Date.now();
    if (now - lastInfoAt > 10 * 60_000) {
      lastInfoAt = now;
      console.log(`[SelfPing] ${via} ok=${pings} fail=${failures} last=${lastMs ?? '-'}ms target=${publicBase}${path}`);
    }
  };

  // Head start is a quarter of the interval, never the interval itself, so the two timers
  // can never fire in the same tick and count two pings for one keep-alive.
  const first = setTimeout(() => { void ping(); }, Math.min(5_000, Math.floor(every / 4)));
  const timer = setInterval(() => { void ping(); }, every);
  first.unref?.();
  timer.unref?.();

  const handle: SelfPingHandle = {
    stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      if (current === handle) current = null;
    },
    stats: () => ({ pings, failures, lastMs, via }),
  };
  current = handle;
  return handle;
}

/**
 * Proof of life for the admin /api/status payload: how many keep-alive pings have landed,
 * how many failed, the last round-trip, and whether they went through the public edge
 * (what we want) or fell back to loopback.
 */
export function selfPingStats(): { running: boolean; everySec: number; target: string } & ReturnType<SelfPingHandle['stats']> {
  const base = {
    running: Boolean(current),
    everySec: Math.round((Number(process.env.T1S_SELF_PING_MS) || DEFAULT_INTERVAL_MS) / 1000),
    target: (process.env.T1S_SELF_URL || DEFAULT_PUBLIC_URL).replace(/\/+$/, '') + '/api/health',
  };
  const st = current?.stats() ?? { pings: 0, failures: 0, lastMs: null, via: 'none' as const };
  return { ...base, ...st };
}
