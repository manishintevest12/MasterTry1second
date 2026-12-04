/**
 * Loopback keep-alive.
 *
 * Production log, 4 Dec 2026 13:48 IST:
 *
 *   lsnode: no request in 300 seconds, exit.
 *   {"module":"Bootstrap","message":"Shutdown requested (SIGTERM)"}
 *
 * The host scales the process to zero after 5 idle minutes. The next visitor then pays
 * for a full boot (DB pool, sources, background warm) with their own request already
 * queued behind it, which is the shape of the 503s in the access log: /api/home/showcase
 * was answered after 5,834 s, /api/scrape/live after 122 s.
 *
 * One loopback request every T1S_SELF_PING_MS (default 120 s, comfortably inside the
 * host's 300 s window) keeps the process alive and warm. It is a plain GET to our own
 * public liveness route: no DB read, no engine work, no seller traffic, no auth.
 *
 * Disable with T1S_SELF_PING=0 (e.g. on a host that bills for it or where the platform
 * already keeps the process resident).
 */
import http from 'node:http';

const DEFAULT_INTERVAL_MS = 120_000;
/** Never fire faster than this, whatever the env says: a 1s ping is a self-DoS. */
const MIN_INTERVAL_MS = 15_000;

export interface SelfPingHandle {
  stop(): void;
  stats(): { pings: number; failures: number; lastMs: number | null };
}

export function startSelfPing(
  port: number,
  path = '/api/health',
  intervalMs = Number(process.env.T1S_SELF_PING_MS) || DEFAULT_INTERVAL_MS,
): SelfPingHandle | null {
  if (String(process.env.T1S_SELF_PING || '1') === '0') return null;
  if (!Number.isFinite(port) || port <= 0) return null;

  const every = Math.max(MIN_INTERVAL_MS, Math.floor(intervalMs));
  let pings = 0;
  let failures = 0;
  let lastMs: number | null = null;
  let stopped = false;
  let lastWarnAt = 0;

  // One socket, reused: the point is to look like a real request, not to open connections.
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

  const ping = (): void => {
    if (stopped) return;
    const startedAt = Date.now();
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'GET', agent, headers: { 'user-agent': 'T1S-SelfPing/1.0' }, timeout: 8_000 },
      (res) => {
        // Drain the body: we only need the request to exist, never its payload.
        res.resume();
        res.on('end', () => {
          pings += 1;
          lastMs = Date.now() - startedAt;
          if ((res.statusCode || 0) >= 500) failures += 1;
        });
      },
    );
    req.on('timeout', () => { req.destroy(new Error('self-ping timeout')); });
    req.on('error', (e: Error) => {
      failures += 1;
      lastMs = Date.now() - startedAt;
      // Warn at most every 10 minutes: a host without a loopback route must not flood the log.
      const now = Date.now();
      if (now - lastWarnAt > 10 * 60_000) {
        lastWarnAt = now;
        console.warn(`[SelfPing] loopback ${path} failed: ${String(e?.message || e)}`);
      }
    });
    req.end();
  };

  // First ping soon after boot (boot itself is the busiest moment), then on a fixed cadence.
  // The head start is a quarter of the interval, never the interval itself, so the two timers
  // can never fire in the same tick and count two pings for one keep-alive.
  const first = setTimeout(ping, Math.min(5_000, Math.floor(every / 4)));
  const timer = setInterval(ping, every);
  first.unref?.();
  timer.unref?.();

  return {
    stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      agent.destroy();
    },
    stats: () => ({ pings, failures, lastMs }),
  };
}
