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

async function startWorker() {
  // OWNER 4 Dec: time every boot stage. The 503 post-mortem could not tell a slow boot from a
  // slow handler, which is exactly the number that settles it next time.
  const bootAt = Date.now();
  const app = await createApp();
  console.log(`[try1second] boot: app ready in ${Date.now() - bootAt} ms`);
  const dist = path.resolve(process.cwd(), 'dist');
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
  const PORT = Number(process.env.PORT || 3000);
  // See server/httpServer.ts: the edge's pooled keep-alive must never outlive Node's,
  // otherwise a phone's search ends in a bare TCP reset (owner bug, 29 Oct).
  listenWithKeepAlive(app, PORT);
  console.log(`[try1second] boot: listening after ${Date.now() - bootAt} ms`);

  // OWNER 4 Dec (503s on /api/home/showcase and /api/scrape/live): the host logs
  // "lsnode: no request in 300 seconds, exit" and scales the process to zero, so the next
  // visitor pays for a whole boot with their request already queued behind it. A loopback
  // ping every 2 minutes keeps the process resident and warm. Never blocks the listen().
  startSelfPing(PORT);

  // Build the home sections off the request path, so the first visitor after a cold start
  // is served from cache instead of waiting on the build.
  void cachedSection('home:showcase', () => buildShowcase()).catch(() => {
    /* a warm miss is not an error: the first request builds it */
  });
}

// WEB_CONCURRENCY=6 (or 'auto') lets all 6 vCPUs serve requests; unset keeps one worker.
boot(startWorker, 'try1second').catch((e) => {
  console.error('[try1second] FATAL: server failed to start:', e);
  process.exit(1);
});
