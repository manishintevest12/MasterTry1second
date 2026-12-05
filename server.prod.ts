/**
 * Try1Second — production entrypoint (bundled to server.cjs by esbuild).
 * No tsx / TypeScript / ESM loader needed on the host: plain Node runs the bundle.
 */
import path from 'path';
import fs from 'fs';
import express from 'express';
import { createApp } from './server/index';
import { boot } from './server/multiCore';
import { listenWithKeepAlive } from './server/httpServer';
import { startSelfPing } from './server/common/selfPing';
import { cachedSection } from './server/api/cachedSections';
import { buildShowcase } from './server/home/showcase';

/** Enough types for the handful of files the front door may serve before the app exists. */
const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.mp4': 'video/mp4',
};

async function startWorker() {
  // OWNER 4 Dec: time every boot stage. The 503 post-mortem could not tell a slow boot from a
  // slow handler, which is exactly the number that settles it next time.
  const bootAt = Date.now();
  const dist = path.resolve(process.cwd(), 'dist');
  const PORT = Number(process.env.PORT || 3000);

  /**
   * FRONT DOOR (owner 4 Dec, third pass on the same 40 s rows: "abhi v yahi issue hai").
   *
   * Everything that was cheap to fix is fixed, and the remaining window is the boot itself:
   * until createApp() resolves, nothing is listening, so every request that arrives during a
   * boot waits for the whole boot. On this host that is the 40.8 s / 42.4 s page rows, and no
   * amount of deferring background work removes it, because MySQL migrations and the source
   * load still have to finish first.
   *
   * So the port now opens immediately with a handler that answers honestly and hands over the
   * moment the real app exists:
   *   /api/health   -> 200 {"status":"online"} (host probes and the self-ping see a live app)
   *   other /api/*  -> 200 starting + pendingRefresh, the exact envelope both clients already
   *                    poll, so a search started during a boot fills in instead of failing
   *   a real file   -> served from dist with its real content-type (never HTML under .js)
   *   anything else -> the built index.html shell, so the SPA paints and its own API calls
   *                    hit the polling path above
   * Nothing here waits, nothing here invents data, and once `real` is set the front door is
   * out of the way for the life of the process.
   */
  let real: any = null;
  let shellHtml: Buffer | null = null;
  try { shellHtml = fs.readFileSync(path.join(dist, 'index.html')); } catch { /* no build present */ }

  const frontDoor = (req: any, res: any) => {
    if (real) return real(req, res);
    const url = String(req.url || '/');
    const clean = url.split('?')[0];
    res.setHeader('Cache-Control', 'no-store');
    if (clean.startsWith('/api/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end('{"status":"online"}');
    }
    if (clean === '/api' || clean.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({
        ok: true,
        starting: true,
        pendingRefresh: true,
        degraded: true,
        honestNotice: 'The engine is starting up. Results appear here automatically in a few seconds.',
        results: [],
        resultsCount: 0,
        sourcesAttempted: [],
        sourcesSucceeded: [],
        sourcesFailed: [],
        servedFrom: 'boot',
      }));
    }
    // A file path must never be answered with HTML (that bug already bit us once on /assets/*.js).
    if (/\.[a-z0-9]{2,5}$/i.test(clean)) {
      const file = path.join(dist, clean.replace(/^\/+/, ''));
      if (file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
        return fs.createReadStream(file).pipe(res);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('asset not found');
    }
    if (shellHtml) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(shellHtml);
    }
    res.writeHead(503, { 'Retry-After': '3', 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Try1Second is starting. Please retry in a few seconds.');
  };

  // Bind first: from this line on, no request can ever wait for the boot.
  listenWithKeepAlive(frontDoor as any, PORT);
  console.log(`[try1second] boot: listening after ${Date.now() - bootAt} ms`);

  // The keep-alive can start straight away: /api/health is answered by the front door.
  startSelfPing(PORT);

  const app = await createApp();
  console.log(`[try1second] boot: app ready in ${Date.now() - bootAt} ms`);

  if (fs.existsSync(dist)) {
    app.use(express.static(dist, {
      // index.html must never be cached (it names the current hashed bundle);
      // hashed /assets/* files are immutable and safe to cache for a year.
      setHeaders: (res: any, filePath: string) => {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-store, must-revalidate');
        else if (/[\\/]assets[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        // OWNER 24 Nov (Lighthouse mobile 63: "Use efficient cache lifetimes - 453 KiB"): the hashed
        // /assets/* files were already immutable, but every image, font and icon in public/ went out with
        // NO cache lifetime, so a repeat visit re-downloaded all of them. They are content-addressed by
        // filename here, so a month plus stale-while-revalidate is safe and the byte saving is immediate.
        else if (/\.(?:png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|otf)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=2592000, stale-while-revalidate=86400');
        }
      },
    }));
    app.get('*', (_req: any, res: any) => { res.setHeader('Cache-Control', 'no-store, must-revalidate'); res.sendFile(path.join(dist, 'index.html')); });
  }

  // Hand over. From here the real app owns every request.
  real = app;
  console.log(`[try1second] boot: handing over to the app after ${Date.now() - bootAt} ms`);

  // Build the home sections off the request path, so the first visitor after a cold start
  // is served from cache instead of waiting on the build.
  void cachedSection('home:showcase', () => buildShowcase()).catch(() => {
    /* a warm miss is not an error: the first request builds it */
  });

  // Same idea for the homepage movie rail (production: GET /api/movies/currently-showing
  // answered in 6.7 s with loop lag 0 ms, i.e. waiting on BookMyShow, not blocked).
  void import('./server/api/routes')
    .then((m) => m.warmNowShowing('Indore'))
    .catch(() => { /* best effort */ });
}

// WEB_CONCURRENCY=6 (or 'auto') lets all 6 vCPUs serve requests; unset keeps one worker.
boot(startWorker, 'try1second').catch((e) => {
  console.error('[try1second] FATAL: server failed to start:', e);
  process.exit(1);
});
