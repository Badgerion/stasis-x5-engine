#!/bin/sh
# A diagnostic matrix, not an assertion of Chromium parity. Real public assets
# are cached locally, and each freeze and restore is a separate OS process.
# No external writes, credentials, or substituted application bundles.
set -eu
cd "$(dirname "$0")/../.."
if [ "$#" -eq 0 ]; then
  set -- 2048 play2048 backbone lit jquery codemirror react vue hn stopwatch paint osm mermaid markdown json sqljs sqlite
fi
mkdir -p realworld-results
failed=0
for site in "$@"; do
  case "$site" in 2048|play2048|backbone|lit|jquery|codemirror|react|vue|hn|stopwatch|paint|osm|mermaid|markdown|json|sqljs|sqlite) ;; *) echo "Unknown expanded site: $site" >&2; exit 2;; esac
  dir="realworld-results/$site"; mkdir -p "$dir"
  rm -f "$dir/snapshot.bin" "$dir/freeze.json" "$dir/restore.json" "$dir/summary.json" "$dir/phase-status.txt" "$dir/phase-freeze.log" "$dir/phase-restore.log"
  if [ "${STASIS_REALWORLD_REUSE_CACHE:-0}" != 1 ] || [ ! -f "$dir/input.json" ]; then
    if ! timeout 150s python3 bench/realworld/prepare.py "$site" >"$dir/capture.log" 2>&1; then
      echo 'capture=failed freeze=not-run restore=not-run' >"$dir/phase-status.txt"
      echo "$site: ASSET_CAPTURE_FAILED"; failed=1; continue
    fi
  fi
  a=0; b=not-run
  timeout "${STASIS_EXPANDED_FREEZE_TIMEOUT:-100}s" node --max-old-space-size=768 bench/realworld/probe.mjs "$site" freeze >"$dir/phase-freeze.log" 2>&1 || a=$?
  if [ "$a" = 0 ] && [ -f "$dir/snapshot.bin" ] && [ -f "$dir/freeze.json" ]; then
    b=0
    timeout "${STASIS_EXPANDED_RESTORE_TIMEOUT:-60}s" node --max-old-space-size=768 bench/realworld/probe.mjs "$site" restore >"$dir/phase-restore.log" 2>&1 || b=$?
  fi
  echo "capture=ok freeze=$a restore=$b" >"$dir/phase-status.txt"
  if ! node bench/realworld/report.mjs "$site" >"$dir/summary.json" 2>&1; then failed=1; fi
  node -e 'const fs=require("fs");const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(r.name+": "+r.result+" ("+process.argv[2]+")")' "$dir/summary.json" "freeze=$a restore=$b"
done
exit "$failed"
