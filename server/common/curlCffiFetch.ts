/**
 * curl_cffi bridge (Node -> python helper).
 *
 * Some mandatory Indian platforms (BookMyShow via Akamai and others) fingerprint
 * TLS/HTTP2 and hard-block Node's undici and plain curl with 403. This bridge
 * shells out to server/acquisition/pyfetch.py, which performs the same honest
 * HTTPS GET/POST with curl_cffi's browser TLS impersonation — still 100%
 * browserless, no automation frameworks, no CAPTCHA/WAF solving. A hard block is
 * reported as blocked (owner policy: never fabricate).
 */
import { spawn } from 'node:child_process';

/**
 * OWNER 30 Oct ('close all HTTP connections properly'): every curl_cffi call is a short
 * python child process. Keep a registry so a graceful shutdown (or a stuck call) can reap
 * them instead of leaving orphaned interpreters holding sockets against the hosting
 * account's process limit.
 */
const liveChildren = new Set<ReturnType<typeof spawn>>();
export function liveBridgeChildren(): number { return liveChildren.size; }
export function killBridgeChildren(): number {
  let killed = 0;
  for (const child of liveChildren) {
    try { child.kill('SIGKILL'); killed += 1; } catch { /* already gone */ }
  }
  liveChildren.clear();
  return killed;
}
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AcquisitionError } from './httpClient';
import { nextProxy, noteProxyResult, rotationEnabled, rotationTries } from './proxyRotator';

// Works under tsx dev (file at server/common/), the bundled server.cjs at repo root,
// and ESM test imports where __dirname does not exist.
const HELPER = (() => {
  const cands: string[] = [];
  try { cands.push(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'acquisition', 'pyfetch.py')); } catch { /* cjs bundle: import.meta shimmed by esbuild */ }
  try { cands.push(path.join(__dirname, 'server', 'acquisition', 'pyfetch.py')); } catch { /* esm: no __dirname */ }
  cands.push(path.join(process.cwd(), 'server', 'acquisition', 'pyfetch.py'));
  return cands.find((c) => fs.existsSync(c)) || cands[cands.length - 1];
})();

/**
 * Shared hosting (CloudLinux) ships an ancient system `python3` (3.6) but usually ALSO offers newer
 * interpreters (python3.9/3.11, /opt/alt/pythonNN/bin/python3, a hPanel virtualenv). Probe candidates once,
 * keep the first one that can really `import curl_cffi` (system install or the vendored wheels).
 */
const PY_CANDIDATES = (): string[] => {
  const c: string[] = [];
  if (process.env.PYTHON_BIN) c.push(process.env.PYTHON_BIN);
  for (const v of ['3.13', '3.12', '3.11', '3.10', '3.9', '3.8', '3.7']) c.push(`python${v}`);
  for (const v of ['313', '312', '311', '310', '39', '38', '37']) c.push(`/opt/alt/python${v}/bin/python3`);
  c.push('/usr/local/bin/python3', '/usr/bin/python3.11', '/usr/bin/python3.9', 'python3', 'python');
  return Array.from(new Set(c));
};

export interface PyProbe { bin: string; version?: string; cffi: boolean; error?: string }
let pyChoice: Promise<string> | undefined;
const probeResults: PyProbe[] = [];

function runProbe(bin: string): Promise<PyProbe> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const fin = (r: PyProbe) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child: ReturnType<typeof spawn>;
    try { child = spawn(bin, [HELPER, '--probe'], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e: any) { return resolve({ bin, cffi: false, error: String(e?.message || e) }); }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } fin({ bin, cffi: false, error: 'probe timeout' }); }, 6000);
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('error', (e) => fin({ bin, cffi: false, error: e.message }));
    child.on('close', () => { try { const j = JSON.parse(out); fin({ bin, version: j.version, cffi: !!j.cffi, error: j.error }); } catch { fin({ bin, cffi: false, error: 'no probe output' }); } });
  });
}

export function pythonBin(): Promise<string> {
  if (!pyChoice) {
    pyChoice = (async () => {
      for (const bin of PY_CANDIDATES()) {
        const r = await runProbe(bin);
        if (r.version || r.error !== undefined) probeResults.push(r);
        if (r.cffi) return bin;
      }
      return 'python3';
    })();
  }
  return pyChoice;
}

/** For /api/health/transport: which interpreters exist and whether curl_cffi loads in each. */
export async function pythonDiagnostics(): Promise<{ chosen: string; probes: PyProbe[] }> {
  const chosen = await pythonBin();
  return { chosen, probes: probeResults.filter((p) => p.version || p.cffi) };
}

export interface CffiResponse {
  status: number;
  body: string;
  /** 'base64' when the caller asked for binary passthrough (images): decode before use. */
  encoding?: 'base64';
  /** Present when requested via opts.returnCookies: the session cookie jar after the call. */
  cookies?: Record<string, string>;
  /** Present when requested via opts.returnHeaders: the raw response headers. */
  headers?: Record<string, string>;
}

async function cffiFetchDirect(
  url: string,
  opts: {
    headers?: Record<string, string>;
    method?: 'GET' | 'POST';
    body?: string;
    timeoutMs?: number;
    impersonate?: string;
    /** Force HTTP/1.1 (some Akamai edges reset HTTP/2 streams from datacenter IPs). */
    httpVersion?: '1.1';
    /** Seed the session cookie jar with these cookies (registrable domain of the URL). */
    cookies?: Record<string, string>;
    /** Return the session cookie jar after the call (for multi-step handshakes). */
    returnCookies?: boolean;
    /** Return response headers after the call (for token-minting flows). */
    returnHeaders?: boolean;
    /** Egress proxy for THIS call (`http://user:pass@host:port`, socks5://...). */
    proxy?: string;
    /** Return the body as base64 instead of decoded text (binary files such as images). */
    binary?: boolean;
  } = {},
): Promise<CffiResponse> {
  const payload = JSON.stringify({
    url,
    method: opts.method || 'GET',
    headers: opts.headers || {},
    ...(opts.body ? { body: opts.body } : {}),
    ...(opts.cookies ? { cookies: opts.cookies } : {}),
    ...(opts.returnCookies ? { returnCookies: true } : {}),
    ...(opts.returnHeaders ? { returnHeaders: true } : {}),
    ...(opts.httpVersion ? { httpVersion: opts.httpVersion } : {}),
    ...(opts.proxy ? { proxy: opts.proxy } : {}),
    ...(opts.binary ? { binary: true } : {}),
    timeoutSec: Math.max(2, Math.ceil((opts.timeoutMs || 20_000) / 1000)),
    impersonate: opts.impersonate || 'safari17_0',
  });

  const py = await pythonBin();
  return new Promise<CffiResponse>((resolve, reject) => {
    const child = spawn(py, [HELPER], { stdio: ['pipe', 'pipe', 'pipe'] });
    liveChildren.add(child);
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      liveChildren.delete(child);
      reject(new AcquisitionError('TIMEOUT', 'curl_cffi bridge timed out'));
    }, (opts.timeoutMs || 20_000) + 5_000);

    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', (e) => {
      clearTimeout(timer);
      liveChildren.delete(child);
      reject(new AcquisitionError('CAPABILITY_UNAVAILABLE', `python3 bridge unavailable: ${e.message}`));
    });
    child.on('close', () => {
      clearTimeout(timer);
      liveChildren.delete(child);
      try {
        const res = JSON.parse(out || '{}');
        if (res.ok) return resolve({ status: res.status, body: String(res.body ?? ''), ...(res.encoding ? { encoding: res.encoding as 'base64' } : {}), ...(res.cookies ? { cookies: res.cookies as Record<string, string> } : {}), ...(res.headers ? { headers: res.headers as Record<string, string> } : {}) });
        reject(new AcquisitionError('SERVER_ERROR', `curl_cffi bridge error: ${res.error || err || 'unknown'}`));
      } catch {
        reject(new AcquisitionError('SERVER_ERROR', `curl_cffi bridge bad output: ${err.slice(0, 200)}`));
      }
    });
    child.stdin.write(payload);
    child.stdin.end();
  });
}

/**
 * Relay-aware entry point (owner 26 Oct): direct curl_cffi FIRST; when the
 * response is a GATE (403/429/challenge/tiny stub) or the bridge itself fails,
 * and the host is in the gated-host policy, the exact same request is retried
 * through the Edge Relay pool (AWS Lambda preferred, Cloudflare Worker second).
 * Every worker keeps calling cffiFetch exactly as before — server-driven.
 */
export async function cffiFetch(
  url: string,
  opts: Parameters<typeof cffiFetchDirect>[1] = {},
): Promise<CffiResponse & { via?: 'direct' | 'aws' | 'cf' | 'proxy' }> {
  // OWNER 9 Dec ("rung se aane wale ka end point curl cffi ko mil jaayega ... bina rung ke v result"):
  // a host that a rescue rung already cracked has a learned recipe (impersonation + the headers that
  // mattered). Try it FIRST, so the common case is one direct call instead of a ladder walk.
  const { applyLearnedRecipe, rememberLearnedRecipe, noteLearnedMiss } = await import('../sources/learnedEndpoint');
  opts = applyLearnedRecipe(url, opts);

  /**
   * OWNER 9 Dec 2026: "jb aaye tho curl ciffi ko de do jiss se next time se normal user ko ye sb mile aur
   * DataDome/Akamai kabhi rok hi naa ske."
   *
   * A phone earns a session for a gated seller once. From then on EVERY curl_cffi request for that host - whichever
   * worker makes it, on whatever process, for a user who has no phone in the room - carries that session, so the
   * gate is met with a cookie a real device already passed. The jar is persistent (host_sessions), so this survives
   * a restart and is shared by every worker instead of living in one process's memory.
   *
   * A caller that sets its own cookie always wins: an explicit handshake is never overwritten.
   */
  const { loadHostSession } = await import('../egress/hostSessions');
  const alreadySessioned = Boolean(opts.cookies && Object.keys(opts.cookies).length)
    || Boolean(opts.headers && Object.keys(opts.headers).some((k) => k.toLowerCase() === 'cookie'));
  if (!alreadySessioned) {
    const earned = await loadHostSession(url).catch(() => '');
    if (earned) {
      const jar: Record<string, string> = {};
      for (const part of earned.split(';')) {
        const i = part.indexOf('=');
        if (i > 0) jar[part.slice(0, i).trim()] = part.slice(i + 1).trim();
      }
      if (Object.keys(jar).length) opts = { ...opts, cookies: jar };
    }
  }

  let direct: CffiResponse | null = null;
  let directError: any = null;
  try {
    direct = await cffiFetchDirect(url, opts);
  } catch (e) {
    directError = e;
  }
  // A learned recipe that comes back gated is a stale recipe: count the miss so it stops being used.
  if (direct && (direct.status === 403 || direct.status === 429)) noteLearnedMiss(url);

  const { hostInPolicy, isGatedResponse, relayConfigured, edgeRelayFetch, noteDirectGate } = await import('../sources/edgeRelay');
  const policyHit = hostInPolicy(url);
  let gated = direct ? isGatedResponse(direct.status, direct.body) : false;
  if (gated) {
    noteDirectGate();
    // The session we sent was refused: drop it so the next rung earns a fresh one instead of replaying a dead cookie.
    if (!alreadySessioned) {
      const { forgetHostSession } = await import('../egress/hostSessions');
      forgetHostSession(url);
    }
  }

  /**
   * OWNER 31 Oct ("rotational proxy ... jiss se ye finish v naa ho kabji"): before giving up on
   * a gate, replay the identical request through rotated proxies from the pool. Each attempt
   * gets a DIFFERENT exit, so one burnt IP can no longer end a source. A leg that succeeds
   * becomes the answer and the call returns as `via: 'proxy'`.
   */
  if ((gated || directError) && rotationEnabled() && !opts.proxy) {
    const tried = new Set<string>();
    const tries = rotationTries();
    for (let i = 0; i < tries; i++) {
      const leg = nextProxy(tried);
      if (!leg) break;
      tried.add(leg.url);
      let res: CffiResponse | null = null;
      let err: any = null;
      // Owner 1 Nov: the 500ms budget is proven by real traffic, so each attempt
      // carries its own round-trip to the rotator (no probe requests, nothing that
      // could look like scraping).
      const startedAt = Date.now();
      try {
        res = await cffiFetchDirect(url, { ...opts, proxy: leg.url });
      } catch (e) {
        err = e;
      }
      const legGated = res ? isGatedResponse(res.status, res.body) : false;
      noteProxyResult(leg.url, {
        ok: !!res && !legGated,
        status: res?.status,
        gated: legGated,
        error: err ? String(err.message || err) : undefined,
        ms: Date.now() - startedAt,
      });
      if (res && !legGated) {
        // The proxy leg proved the request works; remember the recipe so the next call can be direct.
        void rememberLearnedRecipe(url, { impersonate: (opts as any).impersonate, headers: (opts as any).headers, via: 'proxy' });
        return { ...res, via: 'proxy' };
      }
      if (res) {
        // Keep the least-bad response so the caller still reports honestly.
        direct = res;
        gated = legGated;
      }
    }
  }

  if (policyHit && relayConfigured() && (gated || directError)) {
    const relayed = await edgeRelayFetch(url, opts);
    if (relayed && relayed.status === 200 && relayed.body) {
      // THE POINT OF THE WHOLE MODULE: the rung just cracked this host. Hand its recipe to curl_cffi
      // so the next user's call goes direct - no relay, no ladder, no waiting.
      void rememberLearnedRecipe(url, { impersonate: (opts as any).impersonate, headers: (opts as any).headers, via: String(relayed.via || 'relay') });
      return {
        status: relayed.status,
        body: relayed.body,
        ...(relayed.headers ? { headers: relayed.headers } : {}),
        via: relayed.via,
      };
    }
  }

  if (direct) {
    if (direct.status === 200 && direct.body) {
      void rememberLearnedRecipe(url, { impersonate: (opts as any).impersonate, headers: (opts as any).headers, via: 'direct' });
    }
    return { ...direct, via: 'direct' };
  }
  throw directError || new AcquisitionError('SERVER_ERROR', 'curl_cffi bridge unavailable');
}
