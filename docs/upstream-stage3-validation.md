# Exact stage-three integrated verification

Runtime checkpoint `e24d184`, exact tree `e36bffb94f363d9f06973b29dedf94d3b99c41a4`.
- guest.wasm SHA-256 `731eee558dcb06c5fcce1316ba47184b86703fae65b6901554d68edc6e485df5`
- guest.js SHA-256 `8da805ac6844b8a53789649741de2d2924ae6e1ffa3db6f1407518cb484847e0`
- layout.wasm unchanged `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`
- pinned compiler and locked Rust dependencies, native package clean before release test to avoid stale embedded assets.

## Verified exact full suites

**308/308 JavaScript** tests passed, including the standard package list and the anonymous-session transport suite (435.626 seconds shared host). **166/166 Rust** tests passed, no failures or skips, including cross-host restoration, pool isolation, hard memory admission and native realm tests. The original three-tenant frame/worker test has 6 hits, no fallback and one retained 16 MiB instance; native counterpart passed all seven external-iframe tests. The explicit 16 MiB bootstrap test, actual ICU collator/mixed timestamp, WebCrypto, DOM collection identity and imported Wasmi memory tests all passed.

Earlier exact attempts correctly caught the bootstrap and isolated-frame memory regressions. Neither test nor quota was weakened. The trusted source installation is phased and packed locale JSON losslessly escaped into one-byte strings, with all eight decoded locale tables structurally identical. Original stage-two images are deliberately incompatible with the new fingerprint.

## Scope

This incremental release contains genuine live DOM collections, ICU Collator/date formatting, Console diagnostics, digest API, explicit imported Wasmi memory and anonymous scoped session fixture. Figma's 49 original scripts start on the recorded separate diagnostic; actual rendering remains open. No new heavy-application checkbox is claimed. The stage-four native legacy execution, rendering methods, raw transfer and timer work has its own candidate and tests. Final full prior-app regression remains open. Hollow remains untouched.
