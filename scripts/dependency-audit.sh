#!/usr/bin/env bash
# OWNER 5 Dec: a security dashboard reported "26 vulnerabilities detected", almost all urllib3 1.26.x CVEs that were
# fixed years ago. The repo itself was clean (npm audit: 0), which was the real problem: nothing was checking, so a
# stale environment could sit unpatched for months. This is the one command that proves the current state.
#
#   bash scripts/dependency-audit.sh
#
# Exits non-zero if a production dependency has a high or critical advisory, so it can gate a deploy or a CI job.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
fail=0

echo "== npm audit (production) =="
if npm audit --omit=dev --audit-level=high; then
  echo "   production dependencies: clean"
else
  echo "   PRODUCTION DEPENDENCIES HAVE HIGH/CRITICAL ADVISORIES"; fail=1
fi

echo "== npm audit (dev, report only) =="
npm audit --audit-level=high || echo "   dev-only advisories above (do not block a deploy)"

echo "== pip audit (python-engine/requirements.txt) =="
if command -v pip-audit >/dev/null 2>&1; then
  if pip-audit -r python-engine/requirements.txt; then
    echo "   python dependencies: clean"
  else
    echo "   PYTHON DEPENDENCIES HAVE ADVISORIES"; fail=1
  fi
else
  echo "   pip-audit not installed - run: pip install pip-audit"
fi

exit "$fail"
