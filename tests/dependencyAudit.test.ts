import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// OWNER 5 Dec: a security dashboard reported 26 vulnerable dependencies, mostly urllib3 1.26.x. The Python side of
// the repo had NO requirements file at all, so nothing pinned what a scan or a deploy would install. These pins and
// the audit workflow are what keep that finding from coming back.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('python requirements exist and pin the packages the pipeline imports', () => {
  const req = fs.readFileSync(path.join(ROOT, 'python-engine/requirements.txt'), 'utf8');
  for (const pkg of ['urllib3', 'requests', 'curl_cffi', 'playwright', 'pillow']) {
    assert.match(req, new RegExp(`^${pkg}>=`, 'm'), `${pkg} must be pinned to a patched minimum`);
  }
  // The vulnerable line the scan found. Anything that allows 1.26.x again must fail here (comments explain the
  // CVE history, so only real requirement lines are judged).
  const pins = req.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).join('\n');
  assert.ok(!/urllib3\s*[<>=!]*\s*1\./.test(pins), 'urllib3 must never resolve back to the 1.26.x line');
  assert.match(req, /urllib3>=2\.2\./, 'urllib3 must stay on a patched 2.x minimum');
});

test('one command audits both sides, and npm exposes it', () => {
  const sh = fs.readFileSync(path.join(ROOT, 'scripts/dependency-audit.sh'), 'utf8');
  assert.match(sh, /npm audit --omit=dev --audit-level=high/, 'a production advisory must fail the check');
  assert.match(sh, /pip-audit -r python-engine\/requirements\.txt/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['audit:deps'], 'bash scripts/dependency-audit.sh');
});
