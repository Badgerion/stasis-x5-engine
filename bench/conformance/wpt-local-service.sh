#!/usr/bin/env bash
# Start the exact upstream WPT server on loopback in the same network namespace
# as the Stasis runner. No hosts-file edits and no system CA installation.
set -euo pipefail
if [[ $# -lt 2 ]]; then echo "Usage: $0 /path/wpt --out=... [--lock=... --prefix=... --limit=...]" >&2; exit 2; fi
root="$(cd "$1" && pwd -P)"; shift
here="$(cd "$(dirname "$0")" && pwd -P)"
for arg in "$@"; do case "$arg" in --checkout*|--manifest*|--service) echo "Reserved argument: $arg" >&2; exit 2;; esac; done
tmp="$(mktemp -d)"
server=''
cleanup(){ if [[ -n "$server" ]]; then kill -TERM -- "-$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi; rm -rf "$tmp"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
cat > "$tmp/config.json" <<'JSON'
{"server_host":"127.0.0.1","check_subdomains":false,"bind_address":true,"ports":{"http":[8000,8001],"https":[8443,8444]}}
JSON
# Use a clean process group, so all WPT auxiliary listeners are stopped.
(cd "$root" && exec setsid ./wpt serve --config="$tmp/config.json" --no-h2 --no-websocket-h3) >"$tmp/server.log" 2>&1 &
server=$!
ready=false
for ((i=0;i<30;i++)); do
 if ! kill -0 "$server" 2>/dev/null; then break; fi
 if node --input-type=module - "$here/wpt-service.mjs" "$root" <<'JS' 2>/dev/null
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const {requestService}=await import(pathToFileURL(process.argv[2]));
const root=process.argv[3],ca=fs.readFileSync(root+'/tools/certs/cacert.pem'),expected=fs.readFileSync(root+'/resources/testharness.js');
for(const url of ['http://web-platform.test:8000/resources/testharness.js','https://web-platform.test:8443/resources/testharness.js']){
 const r=await requestService(url,{ca,timeout:2000});
 if(r.status!==200||!r.body.equals(expected))process.exit(1);
}
JS
 then ready=true; break; fi
 sleep 1
done
if [[ "$ready" != true ]]; then cat "$tmp/server.log" >&2; echo 'Pinned WPT HTTP/TLS service not ready' >&2; exit 1; fi
node "$here/wpt-suite.mjs" --checkout="$root" --manifest="$root/MANIFEST.json" --service "$@"
