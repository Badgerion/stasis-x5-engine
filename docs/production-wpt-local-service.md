# Production WPT: bounded upstream local HTTP(S) service

This document records the historical v1 Section 1 increment. See the
[worker service v2](production-wpt-worker-service.md) for the next increment. It uses the **official pinned
WPT server** instead of reading raw test bodies as if they had been served.
It does not use Chromium, alter the guest engine, implement a general-purpose
browser transport, or start the production network-identity milestone.

## Exact service and safety boundary

`bench/conformance/wpt-local-service.sh` launches `./wpt serve` from the
selected pristine WPT checkout, on loopback in the same network namespace
as Stasis. HTTP ports 8000/8001 and TLS ports 8443/8444 preserve WPT's named
origins, including web-platform.test and not-web-platform.test subdomains.
The adapter connects to literal 127.0.0.1, not DNS or ambient proxies.
TLS uses only the upstream test CA in the request, verifies hostname and
certificate, and never installs a system CA or edits /etc/hosts. The runner
preflight verifies the exact pinned harness over both HTTP and TLS.
The launcher stops its own auxiliary server process group on exit.

The window executor requests the real generated WPT document, including
server substitutions and META script dependencies. It loads the document
in Stasis and executes the actual classic script elements in order, including
upstream testharness.js and testharnessreport.js. The only injected observer
is a genuine testharness completion callback; no assertion shims, fake
results, forced `done()`, or source substitution. Native guest fetch/XHR
operations are drained through the existing authorized NetworkPolicy, with
real upstream response status, headers and bytes delivered to the guest.
Each transport attempt is recorded (URL, method, status, bytes or error);
request/body/aggregate/time budgets and process isolation remain enforced.

This initial adapter deliberately refuses externally directed requests,
unsupported raw headers, non-classic/scheduled scripts, cross-origin script
loading, document subresources such as frames/images/styles, server policy
headers, cookie/credential and redirect semantics, unsupported realms,
browser-control/testdriver and other unsupported prerequisites. Dynamic
dependency detection is conservative, not a full browser scheduler.
Simple cross-origin CORS is limited to the existing NetworkPolicy and
allowed loopback host/port profile; no general preflight, cookie or
no-cors implementation is claimed. HTTP/2, WebSocket, WebTransport, local/
public IP-address-space ports, full document parser timing, reftests,
and live device permissions are not implemented by this adapter. A
transport limitation cannot be silently counted as a passing case.
At this stage failures can include adapter limitations, not just engine
bugs. The older bounded source profile still supports selected genuine
dedicated-worker tests and remains separate; neither is a replacement
for the other.

## Reproduction

Use the same pinned stable checkout and manifest documented in
[production-reference-profile.md](production-reference-profile.md).

```sh
# Linux/Bash, Node, official upstream WPT Python environment.
ROOT=../wpt-stable
LOCK=bench/conformance/wpt-reference-stable-lock.json
mkdir -p realworld-results
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/service-fetch-basic.json --prefix=fetch/api/basic/ \
  --shard=0/1 --offset=0 --limit=30 --timeout-ms=20000
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/service-https-navigator.json \
  --prefix=html/webappapis/system-state-and-capabilities/the-navigator-object/historical.https.window.js \
  --offset=0 --limit=5 --timeout-ms=20000
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/service-cors-probe.json --prefix=fetch/api/cors/cors-no-preflight.any.js \
  --limit=5 --timeout-ms=20000
node --test test/wpt-service.test.mjs test/conformance-inventory.test.mjs
```

To reproduce the six disjoint stable matrix shards, use the same prefix,
limit, shard 0/20 and offset 0 described in the previous stable comparison
(DOM up to 40, CSSOM/HTML/Fetch/WebStorage/worker up to 10 each), invoking
the service launcher for each sequentially or invoking the runner with
`--service` while one identically configured official server is running.
Merge using the existing WPT inventory and strict merger; it now also
requires matching adapter profile identities. Old/new report schemas and
different runtime/runner/profile fingerprints cannot be mixed as one run.

## Verified observations on unchanged runtime

| Selection | Cases attempted | Pass | Fail | Timeout | Unsupported | Error | Assertions pass/fail |
|---|---:|---:|---:|---:|---:|---:|---:|
| Same 86-case stable matrix | 86 | 11 | 18 | 2 | 53 | 2 | 154 / 94 |
| Fixed Fetch basic sample | 30 | 2 | 4 | 0 | 23 | 1 | 38 / 8 |
| Targeted HTTPS historical navigator case | 1 | 0 | 1 | 0 | 0 | 0 | 4 / 1 |
| Targeted CORS no-preflight source variants | 2 | 1 | 0 | 0 | 1 | 0 | 15 / 0 |

Each report retains the full **135,659 stable WPT case denominator** and
respectively 135,573, 135,629, 135,658 or 135,657 cases unrun. Do not add the
selection counts together; some selections overlap. The 86-case matrix
has 150 observed local request attempts. Eight cases unsupported in the
earlier identical matrix now execute actual assertions (one whole case
pass, seven failures). Three old whole-case passes are unsupported under
the new profile. These are separate measurements, not a cumulative
“best of” score; the new profile intentionally does not run dedicated
workers yet.

Actual examples:

- The original generated `response-url.sub.any.html` loaded the server's
  substituted test script and four real Fetch requests, including a 404.
  All four genuine response-URL assertions passed.
- `header-values-last-event-id.any.html` reached the original
  `echo-header-bytes.py` endpoint, and its actual non-ASCII request
  header byte assertion passed.
- The original CORS `cors-no-preflight.any.html` window variant executed
  all 15 official assertions successfully, including cross-domain,
  cross-port and HTTP-to-HTTPS actual requests to the upstream
  `preflight.py` and stash endpoints. The worker variant remains
  unsupported. The [CORS trace ledger](conformance-reference/service-cors-probe-ledger.json)
  preserves those real requests and assertions.
- The HTTPS historical navigator wrapper, original harness, reporter and
  test script all returned HTTP 200 through TLS validated with the pinned
  test CA. Four actual assertions passed; one failed because
  `registerProtocolHandler` is absent. This is not a whole-case pass.
- A 12-case secure-contexts sample was entirely unsupported (13 transport
  attempts, nine over TLS); iframe and other prerequisite gaps are still
  visible. Do not interpret this as secure-context conformance.

Evidence: [stable matrix ledger](conformance-reference/service-stable-ledger.json),
[Fetch ledger](conformance-reference/service-fetch-basic-ledger.json),
[HTTPS navigator ledger](conformance-reference/service-https-navigator-ledger.json).
SHA-256 respectively `94ea8aa3f15c24df1674ec3b40692d2e67de9cca63894937173b28bb6ae3c7d4`,
`59f43258052e9c114f384ab90c7ea7d22529576e83f8b48f02edaa4725d7d523`,
`0b908bcad367520f2d79a72623d1b1b26229c641bd3609b4408b467bdc3d981f`.
Runtime fingerprint
`42e4c004a22cd4979bed63122d07f3ab04532ea8406cb6d32d3b589a4b3d0ff8`,
service-aware runner fingerprint
`d8cefe52432cc4cf291c79da9c189b7132acdcab57b480fe1699883faa389344`.
No src/assets/package change. The old 27-file, 100-assertion WPT subset
passed again; the nine Node infrastructure/policy tests and five reference
crosswalk tests passed.

Next: genuine server-generated dedicated worker wrapper and local
importScripts graph with worker-origin queue timing; testdriver transport,
frame realm navigation, stylesheet/media resource loading, and actual
browser semantic failures. No unsupported capability is marked complete.

The same-revision [independent reference crosswalk](conformance-reference/service-stable-profile.json)
identifies 149 actual matched passing assertions (previous source profile
had 145). The full 2,144,324 shared reference-PASS named denominator remains:
149 pass, 84 fail, 2 timeout, 1,480 adapter-error, 206 unsupported,
2,080,262 aligned unrun, and 62,141 unmatched/ambiguous/non-testharness.
It records the adapter and exact runtime/runner fingerprint. These are
verified lower bounds, not full platform percentages; do not combine profiles.

The CORS probe ledger SHA-256 is
`1b96633750fe7fdbdca1daac709f243822ce185c0c3fdfab37ae68ed0439d4aa`.
