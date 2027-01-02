# Cross-realm runtime corrections (section 1)

Verified against stable WPT revision
`378208ebc46feee452369329e2c06599f1d27ac8`.
Runtime fingerprint `6bf01ce6d57e5d735e541d35367d902317ef92cc602667ccbd9671439c8a28e5`;
runner fingerprint `c0b554a729a80ad81c50699671c1741fd354c579471ba8d9101a2915449530d9`.
Native guest and layout Wasm bytes are unchanged. Both Node and Rust consume
the modified JS bootstrap assets.

- Dedicated worker event-handler attributes retain non-callable objects exactly,
  clear on primitive assignment, and only call callable handlers. Event listener
  objects and event-handler objects remain distinct.
- AbortSignal.any links composites directly to originating signals. Mark the full
  dependent set aborted before invoking listeners, retain reason identity, fire
  source then dependent events in registration order, and unlink completed
  dependencies before reentrant abort callbacks. Default abort/timeout reasons
  are real realm-local DOMException instances. The graph currently retains
  pending dependents until completion (weak retention/GC behavior and broader
  AbortSignal IDL conformance remain open).
- Restricted parent and child window message endpoints have self-referential
  window/self/frames aliases. These expose the same frozen message proxy, not
  ambient window or DOM access. This is not general WindowProxy conformance.

## Exact observed results

| Original WPT source | Case variants | Observed named subtests |
| --- | ---: | --- |
| dom/abort/abort-signal-any.any.js | 2 (window, dedicated worker) | 28 pass / 0 fail |
| workers/interfaces/DedicatedWorkerGlobalScope/onmessage.worker.js | 1 | 4 pass / 0 fail |
| presentation-api/controlling-ua/PresentationRequest_sandboxing_error.https.html | 1 | 0 pass / 1 fail |

Before this correction the worker AbortSignal.any case had 8/14 passing, the
worker onmessage case failed object assignment, and the Presentation test timed
out on missing parent.window. The latter now reaches the actual assertion and
fails because PresentationRequest is not implemented (ReferenceError, rather
than the expected SecurityError). The controlled TLS cross-origin and opaque
iframe fixtures pass aliases, real message exchange, and no document authority.
The denied embedding fixture still refuses before script capture. These local
fixtures are NOT official WPT cases.

Separate focused Node run: 31 tests, all pass, including fresh-process worker
handler/dependency and sandboxed iframe continuation. The earlier selected WPT
regression suite: 27 files, all pass. Full repository regression: `npm test` passed **340/340**; `cargo test
--release --locked -- --test-threads=1` passed **175/175** (rustc 1.101.0,
Node and Rust cross-process tests included). The previous live-site capture
matrix was not rerun; this is generic runtime regression evidence.
No section 1 checkbox is completed by this increment.

## Same stable 86-case matrix

Re-executed the same six shards as PR 42 on the new runtime: 13 pass,
18 fail, 2 timeout, 51 unsupported, 2 error, 135,573 unrun. Observed
named subtests: 169 pass, 94 fail (previous 163 pass, 100 fail).
Reference intersection: 2,144,324 shared passing named assertions;
164 matched pass, 84 fail, 2 timeout, 1,480 error, 191 unsupported,
2,080,262 aligned unrun and 62,141 unmatched/ambiguous. This is a
diagnostic lower bound, not a platform score. The targeted 4 cases
above are separately reported, not added to the fixed matrix.

- [Exact merged ledger](conformance-reference/runtime-v4-stable-ledger.json.gz)
  SHA-256 uncompressed: `0332658367fe0da75da269e9d6b6944a1c58273d67f61aa032f2e86801234a1d`.
- [Feature rollup](conformance-reference/runtime-v4-feature-rollup.json.gz)
  SHA-256 uncompressed: `1673a83329c403963f61c66adbe2a82d03facdb8f94e3e51ce6ca7ff39437cfc`.
- [Reference comparison](conformance-reference/runtime-v4-profile.json).
- Individual raw shard reports: `conformance-reference/runtime-v4-sample-*.json.gz`.


Raw reports (gzip, SHA-256 of original uncompressed JSON):
- [AbortSignal.any](conformance-reference/runtime-v4-abort-signal-any.any.json.gz):
  `088d89fc517df3b747ae6815a496e63dbaf3e9b04716de39eb9e645ca3caab7e`
- [Worker onmessage](conformance-reference/runtime-v4-onmessage.worker.js.json.gz):
  `37db90748d0127819c4342d378725c4650e5a204b6d89a25ed38b420f32f422f`
- [Presentation sandbox](conformance-reference/runtime-v4-PresentationRequest_sandboxing_error.https.html.json.gz):
  `cc6c1b5fc91a11884d9a708dc4a9d9bcd4af83f00436cc7d5fdeabd1275107a2`

Reproduce using the stable checkout and `bench/conformance/wpt-local-service.sh`
with the stable reference lock and source path prefix. Run
`node --test test/worker-resume.test.mjs test/iframe-resume.test.mjs test/worker-network.test.mjs test/network-guest.test.mjs`
and `node test/wpt-frame-service-fixture.mjs /path/to/stable-wpt`.
