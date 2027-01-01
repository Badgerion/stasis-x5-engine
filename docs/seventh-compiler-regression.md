# Seventh candidate: existing compiler-gate regression

Runtime checked: `f5688794f479521c5428326f30616a457e8e9516`, tree `bb3bc7dbb735323969d768150284fd9e695437ac`. Packaged guest SHA256 `010f3640a171a9b00e4130ef1eb243fcebbb50d4ee931023fb4ca08dd6c4d4b7`; packaged portable layout SHA256 `6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278`. These are fresh runs with the shipped portable provider (no custom/native helper), copying only previously captured exact public inputs into an otherwise clean checkout. No old snapshots or app-state replay.

## Actual Sandpack bundler, Babel and HMR

Reproduce with the existing gate and its exact public capture policy:

```sh
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/sandpack-bundler-frame.mjs compile-freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/sandpack-bundler-frame.mjs compile-restore
```

The gate's explicit engine host clock advances 100ms per task, recording its epoch in the snapshot metadata. This is actual upstream cross-origin Sandpack/Babel code and dependency responses, using a small standalone authored input program, not the original React docs gallery. `SANDPACK_FULL_COMPILE_PASS`: actual initial compilation in 30 turns, DOM heading `Sandpack initial`, real button click `1`, another pending protocol-driven click. 16 bounded microtask checkpoint limits recovered during initial compilation. Snapshot 26,060,442 bytes, SHA256 `46b6ed7b0ca786243f196bcb3570f312e5a1dbb8c149e9a96dcd4356e3136da4`.

In a new process, `SANDPACK_FULL_COMPILE_COLD_PASS`: restore engine in 14,704 ms on this shared test environment, same original frame proxy and button JavaScript identities, persisted click `1` before any new tick; pending protocol click `2`, direct new click `3`; real subsequent HMR compile in 20 turns with heading `Sandpack restored`, actual new click `1`. Zero cold checkpoint errors, no new resolver calls or outer errors. Compiler's actual prior captured package dependencies reused. This is functional evidence, not a clean initial-start checkpoint or throughput claim.

## Original React docs example in actual standalone Sandpack

```sh
node bench/realworld/original-react-gallery.mjs freeze
node bench/realworld/original-react-gallery.mjs restore
```

This stricter separate gate uses exactly the original React.dev article's second working sculpture gallery (not a substituted app), the original Sandpack template and public React/ReactDOM 19.3.0-canary-f1f7ed2a-20260904 packages. Original App.js SHA256 `7d837ea6b1e8f53befd73370bef8a216f8181e4643972c26574d6c066e7459b6` and data.js SHA256 `9273d60c2c6ec91c66d82a396cfe41d381b23fe22b581f3ff4076ac233d33f5d`. Original upstream protocol start/status/console/state/done/success, `compilatonError:false`, zero compile error logs. Rendered Homenaje a la Neurocirugía (1 of 12) at turn25. Real Next advanced Floralis Genérica (2 of 12). Snapshot27,575,588 bytes, SHA256 `bacf9cee373f745860bce9b7a09300e296c9472a91f68f52f8694c9481d06810`.

`ORIGINAL_GALLERY_COLD_PASS` in distinct PID6→16, restore6,452 ms, exact original frame proxy/button identity retained, Floralis (2 of 12) prior to action. New real Next→Eternal Presence (3 of 12), no new resolver or package request, zero cold errors. Initial compiler had 16 recovered bounded checkpoint errors. This standalone replay proves the original gallery code and compiler, not the full parent React docs hydration/expand process, editor or image pixels. The earlier actual parent-driven integrated gallery remains separately documented.
