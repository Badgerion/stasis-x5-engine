# Production WPT: standalone workers and bounded frame service

Section 1, increment six. The `local-wpt-service-v3` profile builds on
[the original dedicated-worker service](production-wpt-worker-service.md).
The runtime itself is unchanged. This is a conformance execution
increment, not full frame/browser compatibility.

## Actual resource/realm execution

- Accept the official standalone `.worker.js` source and its generated
  `.worker.html` wrapper, in addition to the `.any.worker.html`
  wrapper. The real source imports its own harness and reports its
  actual results through the official outer harness. No replacement JS.
- Parse served parent HTML using Stasis's native parser to obtain the
  exact static iframe plan. For a static HTTPS external document,
  capture its actual document and literal same-origin classic script
  and stylesheet resources, with the existing transport limits.
  Admit only cross-origin or explicitly opaque sandboxed frames.
  Sandbox tokens outside the supported subset, same-origin DOM alias
  semantics, arbitrary HTTP frame URLs, dynamic navigation, unsupported
  resource attributes and nested dependencies remain unsupported.
- Admit opaque sandboxed static srcdoc with no external resources.
  Preserve the original child bytes; never convert same-origin
  documents to opaque frames to make a test pass.
- Validate each capture using the actual `frameResolverHostEntry`,
  then install an exact URL allowlist before constructing the guest.
  No new runtime egress authority, DNS, ambient cookies, or cross-origin
  resource resolver. Embedding/security policy response headers and
  child meta HTTP-equivalent policies are refused.
- Observe actual child realm lifecycle before dispatching the parent
  load event. Parent DOMContentLoaded and load are separate guest
  turns. Frame errors report bounded guest diagnostics, actual child
  identity/origin/readyState, resolved URLs and observed loaded count.
  No fabricated child load event or test completion. The textual
  dependency checks are conservative; this is not a parser-timing,
  arbitrary navigation, or same-origin DOM implementation.

## Evidence

Same pinned stable WPT revision and full 135,659-case denominator. These
selections can overlap and must not be added. The exact unchanged runtime
fingerprint is
`42e4c004a22cd4979bed63122d07f3ab04532ea8406cb6d32d3b589a4b3d0ff8`;
the v3 runner fingerprint is
`c0b554a729a80ad81c50699671c1741fd354c579471ba8d9101a2915449530d9`.

| Selection | Attempted | Pass | Fail | Timeout | Unsupported | Error | Observed assertions pass / fail |
|---|---:|---:|---:|---:|---:|---:|---:|
| Same six-shard stable matrix | 86 | 12 | 19 | 2 | 51 | 2 | 163 / 100 |
| DedicatedWorkerGlobalScope directory | 14 | 2 | 1 | 0 | 11 | 0 | 6 / 1 |
| Response URL variants | 2 | 2 | 0 | 0 | 0 | 0 | 8 / 0 |
| CORS no-preflight variants | 2 | 2 | 0 | 0 | 0 | 0 | 30 / 0 |
| Presentation sandbox test | 1 | 0 | 0 | 1 | 0 | 0 | 0 / 0 |
| Static sandboxed autofocus test | 1 | 0 | 0 | 0 | 1 | 0 | 0 / 0 |

The unchanged 86-case matrix unlocked one actual new pass:
`dom/events/event-global.worker.js` in the genuine standalone worker.
Both previous paired CORS and response URL tests still pass every
assertion in both variants. In the complete selected
DedicatedWorkerGlobalScope directory, the genuine standalone
EventTarget and postMessage return-value tests pass (three assertions);
the onmessage test has three passes and one failure because assigning
an object returns null instead of the original object. Eleven tests
still require window-driven worker resource loading; this is a measured
adapter gap rather than evidence those APIs fail.

The original HTTPS WPT Presentation sandboxing test captured its real
child document, harness, reporter and common script. The actual sandboxed
child loaded, reached readyState complete and has origin null. Parent load
was dispatched only after actual child load. The original child script
then hit `cannot read property 'postMessage' of undefined` because
`parent.window` is absent in the current restricted parent proxy.
The original code attempts `parent.window.postMessage`. This is a real
runtime gap; its case **timed out, not passed**. The sandboxed autofocus
case remains unsupported because its helper includes dynamic resource
navigation. No unsupported cases were hidden.

Separately, a **controlled integration fixture** (not a WPT inventory
case) served a genuine TLS-validated parent, child and classic child
script using the pinned test-only WPT CA and actual testharness. A real
opaque frame received a message, retained a counter and sent its
actual value, origin and source identity back. The harness passed
one test containing five assertions. A separate true cross-origin HTTPS
child passed the same five assertions with its actual tuple origin and
actual external script. A third fixture response bearing
X-Frame-Options: DENY was rejected before child script capture. The
[controlled output](conformance-reference/frame-service-v3-controlled-fixture.json)
is kept separate from official WPT results.

45 Node tests passed (transport/inventory, worker/worker-network and
iframe/external-iframe suites including cold-process continuations).
The previous 27-file supported WPT subset again passed 100/100
assertions; five reference crosswalk and three feature rollup tests
passed. No runtime or packaged asset changed.

## Reproduce

Use the pinned stable checkout and official local launcher documented in
the [service guide](production-wpt-local-service.md), with the same
six matrix shards. Additional selections:

```bash
ROOT=../wpt-stable
LOCK=bench/conformance/wpt-reference-stable-lock.json
mkdir -p realworld-results
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/standalone.json \
  --prefix=workers/interfaces/DedicatedWorkerGlobalScope/ --limit=40 --timeout-ms=20000
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/presentation.json \
  --prefix=presentation-api/controlling-ua/PresentationRequest_sandboxing_error.https.html \
  --limit=5 --timeout-ms=20000
bench/conformance/wpt-local-service.sh "$ROOT" --lock="$LOCK" \
  --out=realworld-results/focus.json \
  --prefix=html/interaction/focus/the-autofocus-attribute/no-sandboxed-automatic-features.html \
  --limit=5 --timeout-ms=20000
# Server must not be using port 8443 during this separate fixture.
node test/wpt-frame-service-fixture.mjs "$ROOT"
node --test test/wpt-service.test.mjs test/conformance-inventory.test.mjs \
  test/worker-resume.test.mjs test/worker-network.test.mjs \
  test/iframe-resume.test.mjs test/external-iframe-resume.test.mjs
```

Original complete JSON evidence is compressed; decompress with
`gzip -dc` before feeding the existing ledger/feature/profile tools.
The uncompressed SHA-256s are:

| Evidence | SHA-256 |
|---|---|
| [Stable matrix](conformance-reference/frame-service-v3-matrix.json.gz) | `6d12acb9a53f6b223e04a03a7d1fe153a04b592b2b8da088ce12f34455b96b25` |
| [Standalone workers](conformance-reference/frame-service-v3-standalone-workers.json.gz) | `835f7b1d3d5da6c42d6e312f69e1260755c8dfe4ac44c456fd591496bb0e1918` |
| [Presentation frame](conformance-reference/frame-service-v3-presentation.json.gz) | `1b9123b422dde0c5dabd87d31ffcfc51cd74f6d45429c1552b14037a4945870d` |
| [Focus frame](conformance-reference/frame-service-v3-focus.json.gz) | `1bfa4dcf504a12e9acb48981359aa934df6c305f870a81c1460a890021b90ba4` |
| [Response URL](conformance-reference/frame-service-v3-response-url.json.gz) | `1549f57b31f00ec92e5be6c1ec974de678825351a53d7994356f44720255f082` |
| [CORS](conformance-reference/frame-service-v3-cors.json.gz) | `7d6a9c674d9780adb61c75000a26f89952372b68aa5a45eb181e7a3f625aef1c` |
| [Feature rollup](conformance-reference/frame-service-v3-feature-rollup.json.gz) | `7e9c86e7828b0ee00a2cd3571e74c5f6232e2ec78be398b314e8b4362ab9c41c` |

Next: genuine general window-driven worker script graphs, testdriver,
reftests and measured runtime gaps in cross-realm WindowProxy,
AbortSignal and EventHandler semantics. Section 1 stays open.

The [same-pin reference crosswalk](conformance-reference/frame-service-v3-reference-profile.json)
contains 158 matched Stasis passing assertions and 90 failures out of
2,144,324 shared Chrome/Firefox passing named assertions. It retains
2 timeouts, 1,480 errors, 191 unsupported, 2,080,262 aligned unrun and
62,141 unmatched/ambiguous/non-testharness assertions. This is a
verified lower bound, not a release score.
