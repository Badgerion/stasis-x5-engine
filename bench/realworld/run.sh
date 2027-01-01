#!/bin/sh
# Public-site smoke test. Requires Node, Python 3, curl and timeout.
set -eu
cd "$(dirname "$0")/../.."
if [ "$#" -eq 0 ]; then set -- w3 todo todo-vue todo-svelte react vue svelte hn calc excalidraw desmos stopwatch; fi
if [ "${STASIS_REALWORLD_REUSE_CACHE:-0}" != 1 ]; then
  mkdir -p realworld-results
  python3 bench/realworld/prepare.py "$@"
fi
for site in "$@"; do
  echo "=== $site ==="
  rm -f "realworld-results/$site/snapshot.bin" "realworld-results/$site/freeze.json" "realworld-results/$site/restore.json"
  timeout 120s node --max-old-space-size=768 bench/realworld/probe.mjs "$site" freeze || true
  if [ -f "realworld-results/$site/snapshot.bin" ]; then
    timeout 60s node --max-old-space-size=768 bench/realworld/probe.mjs "$site" restore || true
  fi
done
node bench/realworld/report.mjs "$@"
