# Exact stage-one integrated verification

The tested runtime was the exact source and binary tree checkpoint
`26ab01f2472366d75923959f5dc7f36139c32628`. Additional changes in this release
are evidence, conformance harnesses and checklist documentation only.

- guest.wasm SHA256: `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`
- guest bootstrap SHA256: `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`
- layout.wasm SHA256: `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`
- Official pinned WASI SDK 35, Rust 1.101.0, locked nested Wasmi dependencies. The original guest image is intentionally incompatible; exact prior-release snapshot was refused with guest-image-mismatch. No migration promise.

## Release test results

- **279/279 JavaScript tests passed**, same npm test list with Node test concurrency 2 (823.354 s shared host).
- **159/159 Rust tests passed** (`cargo test --release --locked -p stasis-x5-engine -- --test-threads=2`). Included exact real Node→Rust→Node resizable buffers, queued worker transfer, and raw-source policy-bound portable restoration. No failures.
- Genuine pinned upstream WPT: **18/18 files, 71/71 subtests passed**, independently verified exact guest/bootstrap/layout with unmodified upstream testharness.js. 12/12 additional focused authority/identity and cold checks also passed.
- Pinned Test262: **399/400 runnable** plus eight predetermined skips; the sole official test fails because Stasis intentionally rejects an arbitrary Test262-specific import attribute before its expected fixture SyntaxError. Host policy tested independently, not counted as a Test262 pass. All formerly missing 356 RAB/typed-array/Set variants pass. Official class-fields addendum **48/48**; the previously invalid instance prototype property and both prior internal module-rejection failures now pass genuine semantics tests.
- Explicit raw large-module policy: legitimate exact-source 9/25 MiB sources, live exports, UTF-8, per/aggregate/outer-memory bounds, exact URL capability and host-policy reauthorization; Node/Rust cold portability and negative tests. Actual original VS Code 26.8 MB source transported into guest, forthcoming compiler performance and genuine editor gate separate.

See [prior application regressions](upstream-stage1-regression.md), [deployed compiler gates](upstream-stage1-compiler-regressions.md), [Excalidraw original proof](stage1-excalidraw-regression.md) for exact feature evidence. Outstanding final application regression/large-app checks remain in the [milestone checklist](upstream-compatibility-checklist.md), not silently passed. No Chromium or Hollow dependency, no fabricated app features, no protected app source/captures committed.
