# Cross-realm runtime corrections (section 1)

Focused candidate verification against stable WPT revision
`378208ebc46feee452369329e2c06599f1d27ac8`.
Runtime fingerprint `6bf01ce6d57e5d735e541d35367d902317ef92cc602667ccbd9671439c8a28e5`;
runner fingerprint `c0b554a729a80ad81c50699671c1741fd354c579471ba8d9101a2915449530d9`.
Native guest and layout Wasm bytes are unchanged. Both Node and Rust consume
the modified JS bootstrap assets; full host regression verification is required
before merge.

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
regression suite: 27 files, all pass. The full repository-wide JS and Rust
regressions are pending at this candidate checkpoint. Do not promote the old
86-case ledger to this runtime fingerprint or claim platform coverage from the
four targeted cases. No section 1 checkbox is completed by this increment.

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
