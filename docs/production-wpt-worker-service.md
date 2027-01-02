# Production WPT: original dedicated-worker service tests

Section 1, increment five. The `local-wpt-service-v2` profile extends the
previous [HTTP(S) service](production-wpt-local-service.md) with the
official generated classic `.any.worker.html` wrapper. It runs the
unchanged wrapper's `fetch_tests_from_worker(new Worker(...))`, actual
worker entry script, actual harness, META dependencies and original
test body in Stasis's independent guest worker realm. Results are
collected through the official window harness's remote worker protocol,
not synthesized or concatenated with the window script.

The test adapter pre-captures the literal same-origin importScripts graph
from the actual pinned service, using the worker entry URL as the immutable
base. It limits capture to 32 unique scripts and the existing request and
byte budgets, checks the worker harness byte-for-byte, and registers only
the captured URLs in the guest. It denies cross-origin imports and
recognized nonliteral import graphs; the textual scan is conservative,
not a complete JavaScript dependency analyzer. It is not a general
worker network loader. Worker Fetch requests are drained through the
existing explicit worker-enabled NetworkPolicy and logged with their
actual worker ID and entry URL. The local-only transport, TLS validation,
policy checks and process isolation are unchanged.

Standalone `.worker.js` wrappers, module workers, shared/service workers,
dynamic/import-policy tests, frames, real testdriver, cookie/redirect
semantics and unsupported resources remain open. This tests compatibility
already present in the runtime; no runtime code or assets changed.

## Results

The pin and complete stable denominator are unchanged: 135,659 cases
at WPT revision `378208ebc46feee452369329e2c06599f1d27ac8`.
The v2 runner and old v1 report are distinct execution identities.

| Selection | Attempted | Pass | Fail | Timeout | Unsupported | Error | Observed assertions pass / fail |
|---|---:|---:|---:|---:|---:|---:|---:|
| Same six-shard stable matrix | 86 | 11 | 19 | 2 | 52 | 2 | 162 / 100 |
| Fetch basic fixed sample | 30 | 3 | 6 | 1 | 17 | 3 | 47 / 11 |
| Response URL variants | 2 | 2 | 0 | 0 | 0 | 0 | 8 / 0 |
| CORS no-preflight variants | 2 | 2 | 0 | 0 | 0 | 0 | 30 / 0 |
| WebCryptoAPI shard 0/20 | 17 | 0 | 10 | 3 | 0 | 4 | 11 / 1,280 |

These selections may overlap; do not add their totals. Every report keeps
the unrun cases. The equivalent 86-case v1 matrix had 154 passing and 94
failing observed assertions. The worker AbortSignal.any() case previously
classified unsupported now executes 14 actual assertions: eight pass,
six fail. Among them, an abort reason fails the DOMException brand check
in a worker. The remaining window-case statuses are unchanged.

- The genuine generated worker response-URL test passes 4/4 assertions,
  including four actual worker-origin HTTP requests and a 404; the
  window variant also passes 4/4.
- The genuine original worker CORS no-preflight test passes **15/15**
  assertions across HTTP(S), ports and WPT domains with its actual
  META helpers and 30 worker-origin transport requests. The window
  variant also passes 15/15. This is not general CORS/preflight parity.
- The fixed Fetch sample reveals additional header parsing errors, a
  blob-worker timeout, historical and header-case assertion failures,
  and a seven-assertion about: scheme worker pass.
- The fixed HTTPS WebCryptoAPI sample exercises real worker imports,
  including a query variant, and exposes a large failure cluster:
  missing callable methods, differing exception types and EdDSA
  validation failures. Some cases have harness errors or timeouts.
  Inspect the actual failures before attributing all of them to
  missing cryptographic algorithms; this is not 1,280 independent
  missing APIs.

All eight Node conformance/transport tests, five reference crosswalk
tests, three feature rollup tests, 25 worker/worker-network regression
tests (including actual cold continuation), and the previous 27-file,
100-assertion supported WPT subset passed. The runtime fingerprint is
`42e4c004a22cd4979bed63122d07f3ab04532ea8406cb6d32d3b589a4b3d0ff8`;
v2 runner fingerprint
`9db8ac9f45e2044f8b7d8d5057b37787d5209e71d5388f5036dfa4711faaed57`.

## Reproduction and full ledgers

Use the pinned stable checkout, manifest and launcher from the previous
[service guide](production-wpt-local-service.md). The six stable matrix
shards are identical to that guide. For the other selections:

```bash
ROOT=../wpt-stable
LOCK=bench/conformance/wpt-reference-stable-lock.json
mkdir -p realworld-results
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/response-url.json \
  --prefix=fetch/api/basic/response-url --limit=20 --timeout-ms=20000
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/cors.json \
  --prefix=fetch/api/cors/cors-no-preflight.any.js --limit=5 --timeout-ms=20000
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/fetch-basic.json \
  --prefix=fetch/api/basic/ --limit=30 --timeout-ms=20000
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/crypto.json \
  --prefix=WebCryptoAPI/ --shard=0/20 --limit=20 --timeout-ms=20000
# Nonzero means non-passing cases, not that the report should be discarded.
node --test test/wpt-service.test.mjs test/conformance-inventory.test.mjs
node --test test/worker-resume.test.mjs test/worker-network.test.mjs
```

Complete original JSON reports are compressed to keep the repository
small. Decompress using `gzip -dc` and feed directly to the existing
ledger/profile/feature tools. Uncompressed SHA-256s:

| Evidence | SHA-256 |
|---|---|
| [Stable matrix](conformance-reference/worker-service-matrix.json.gz) | `1d6b41b84c4c8ff94aa5c9fd4da6b2cdf8a72fd8b427d6d52faa3958ebe4e022` |
| [Response URL](conformance-reference/worker-service-response-url.json.gz) | `a6a5bc51baa6d9496851dddef2eef1f74f398d61585480280e5747fed90dc127` |
| [CORS worker and window](conformance-reference/worker-service-cors.json.gz) | `c90ab8f0f203b6f1fbbc32aebf4d4c950aef3da77cac4c6f057050c627fcad1a` |
| [Fetch basic](conformance-reference/worker-service-fetch-basic.json.gz) | `d02e5b90a58755f01a05447cf391590da4a653f5a6faae764fa8d44f61c11d8d` |
| [WebCryptoAPI sample](conformance-reference/worker-service-crypto.json.gz) | `c5abb9b7c1f5acec7250fad23c61bbb0f3e883ace73f386ecbbc6f02b13b9f0d` |
| [Stable matrix feature rollup](conformance-reference/worker-service-feature-rollup.json.gz) | `a834cdbc3af2327a92fe67d6739d0e1e17f5784b241379478b40f79647fdc65a` |

Next: standalone worker wrapper, frame navigation/resource loading
and general upstream failure clusters. Section 1 remains open.

The [same-pin independent Chrome/Firefox crosswalk](conformance-reference/worker-service-reference-profile.json)
now has 157 matched Stasis passing assertions and 90 failures of the full
2,144,324 shared reference-PASS denominator. It retains 2 timeouts,
1,480 adapter errors, 192 unsupported, 2,080,262 aligned unrun and 62,141
unmatched/ambiguous/non-testharness assertions. The count increased from
149 to 157 on the same matrix. It is a measured lower bound, not a
release score, and the reference test browsers are not runtime dependencies.
