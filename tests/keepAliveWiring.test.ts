import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * OWNER 4 Dec: the host log kept printing "lsnode: no request in 300 seconds, exit." even though the keep-alive
 * module existed. A keep-alive that is never armed is the same as none, so this pins the wiring: the production
 * boot must arm it, and the ping must carry a cache-buster (a fixed URL can be answered by the CDN and never reach
 * lsnode, which is exactly how the idle timer kept running).
 */
test('the production boot arms the self-ping', () => {
  const boot = readFileSync('server.prod.ts', 'utf8');
  assert.match(boot, /startSelfPing\(PORT\)/);
});

test('every keep-alive ping is unique so no cache can answer it', () => {
  const src = readFileSync('server/common/selfPing.ts', 'utf8');
  assert.match(src, /ping=\$\{Date\.now\(\)\}/);
  assert.match(src, /127\.0\.0\.1/);
});
