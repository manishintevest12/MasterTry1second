/**
 * HOST SESSIONS — the cookie a phone earned for a gated seller, kept so a NORMAL user never meets the gate.
 *
 * OWNER 9 Dec 2026: "jb aaye tho curl ciffi ko de do jiss se next time se normal user ko ye sb mile aur
 * DataDome/Akamai kabhi rok hi naa ske."
 *
 * The pool already captured the session a phone earned (set-cookie from a fetch, document.cookie from a WebView
 * render) but kept it in one process's memory: a restart, a second worker, or any caller that did not walk the
 * rescue ladder never saw it. That is why the data still felt device-only.
 *
 * This module is the single home for those sessions:
 *   - memory map for the hot path (synchronous reads, no await);
 *   - a `host_sessions` table so the session survives a restart and every process sees the same jar;
 *   - `sessionCookieHeader` for callers that already have it loaded, `loadHostSession` for the cold path.
 *
 * Only cookies a seller's own response set are stored, only for that exact host, and only name=value pairs —
 * attributes (Path/Domain/Expires/…) are dropped. Nothing about the person is stored or forwarded.
 */
import { getStore } from '../common/db';
import { log } from '../common/logger';

const TTL_MS = Math.max(60_000, Number(process.env.T1S_DEVICE_SESSION_MS || 15 * 60_000));
const MAX_HOSTS = Math.max(20, Number(process.env.T1S_DEVICE_SESSION_HOSTS || 120));

/** Cookie attributes that look like name=value but are not cookies; storing them would send junk to the seller. */
const COOKIE_ATTRIBUTES = new Set([
  'path', 'domain', 'expires', 'max-age', 'samesite', 'secure', 'httponly', 'priority',
  'partitioned', 'version', 'comment', 'commenturl', 'discard', 'port',
]);

const memory = new Map<string, { at: number; cookie: string }>();
let tableReady: Promise<void> | null = null;

function hostOf(value: string): string {
  const v = String(value || '').trim();
  if (!v) return '';
  if (v.includes('://')) {
    try { return new URL(v).hostname.toLowerCase(); } catch { return ''; }
  }
  return v.toLowerCase();
}

function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = getStore()
      .execute(
        `CREATE TABLE IF NOT EXISTS host_sessions (
           host VARCHAR(190) PRIMARY KEY,
           cookie TEXT NOT NULL,
           updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
         )`,
      )
      .then(() => undefined)
      .catch((e: any) => {
        tableReady = null; // retry on the next call rather than caching a failure forever
        log.warn('Egress', 'host_sessions table unavailable', { error: String(e?.message || e).slice(0, 120) });
      });
  }
  return tableReady;
}

/** Parse set-cookie lines OR a WebView `document.cookie` string into name=value pairs. */
export function cookiePairs(input: string | string[] | undefined): string[] {
  const raw = Array.isArray(input) ? input : [String(input || '')];
  const out: string[] = [];
  for (const line of raw) {
    for (const chunk of String(line || '').split(/,(?=\s*[A-Za-z0-9_-]+=)/)) {
      for (const part of chunk.split(';')) {
        const pair = part.trim();
        if (!/^[A-Za-z0-9_.-]+=[^;\s]*$/.test(pair)) continue;
        if (COOKIE_ATTRIBUTES.has(pair.slice(0, pair.indexOf('=')).toLowerCase())) continue;
        out.push(pair);
      }
    }
  }
  return out;
}

/** Store the session a host answered with, merging over what we already had. Survives restarts (DB). */
export function rememberHostSession(urlOrHost: string, setCookie: string | string[] | undefined): void {
  const host = hostOf(urlOrHost);
  if (!host) return;
  const pairs = cookiePairs(setCookie);
  if (!pairs.length) return;

  const prev = memory.get(host);
  const merged = new Map<string, string>();
  if (prev && Date.now() - prev.at < TTL_MS) {
    for (const p of prev.cookie.split('; ')) {
      const i = p.indexOf('=');
      if (i > 0) merged.set(p.slice(0, i), p.slice(i + 1));
    }
  }
  for (const p of pairs) {
    const i = p.indexOf('=');
    if (i > 0) merged.set(p.slice(0, i), p.slice(i + 1));
  }
  if (memory.size >= MAX_HOSTS && !memory.has(host)) memory.clear();
  const cookie = [...merged].map(([k, v]) => `${k}=${v}`).join('; ');
  memory.set(host, { at: Date.now(), cookie });

  // Persist so the next process (and every user) starts with the session instead of meeting the gate.
  void ensureTable()
    .then(() =>
      getStore().execute(
        `INSERT INTO host_sessions (host, cookie) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE cookie = VALUES(cookie), updated_at = CURRENT_TIMESTAMP`,
        [host, cookie],
      ),
    )
    .catch(() => undefined);
}

/** Synchronous read from memory; '' when this process has not seen the session yet. */
export function sessionCookieHeader(urlOrHost: string): string {
  const host = hostOf(urlOrHost);
  if (!host) return '';
  const hit = memory.get(host);
  if (!hit) return '';
  if (Date.now() - hit.at >= TTL_MS) { memory.delete(host); return ''; }
  return hit.cookie;
}

/**
 * Cold-path read: memory first, then the table. Called by curl_cffi before every gated request, so a normal user
 * with no phone in the room still walks in with the session a phone already earned.
 */
export async function loadHostSession(urlOrHost: string): Promise<string> {
  const host = hostOf(urlOrHost);
  if (!host) return '';
  const hot = sessionCookieHeader(host);
  if (hot) return hot;
  try {
    await ensureTable();
    const rows = await getStore().query<{ cookie: string; updated_at: string | Date }>(
      'SELECT cookie, updated_at FROM host_sessions WHERE host = ? LIMIT 1',
      [host],
    );
    const row = rows?.[0];
    if (!row?.cookie) return '';
    const at = row.updated_at ? new Date(row.updated_at as any).getTime() : Date.now();
    if (Number.isFinite(at) && Date.now() - at >= TTL_MS) return ''; // an expired session is not a session
    memory.set(host, { at: Number.isFinite(at) ? at : Date.now(), cookie: String(row.cookie) });
    return String(row.cookie);
  } catch {
    return '';
  }
}

/** A gated answer means the session is dead: drop it so the ladder earns a fresh one. */
export function forgetHostSession(urlOrHost: string): void {
  const host = hostOf(urlOrHost);
  if (!host) return;
  memory.delete(host);
  void ensureTable()
    .then(() => getStore().execute('DELETE FROM host_sessions WHERE host = ?', [host]))
    .catch(() => undefined);
}

/** Test seam. */
export function __clearHostSessions(): void { memory.clear(); }
export function __hostSessionHosts(): string[] { return [...memory.keys()]; }
