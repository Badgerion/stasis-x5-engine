# QuickJS provenance and Stasis integration

The vendored files (except the Stasis differences enumerated below) come from
[bellard/quickjs](https://github.com/bellard/quickjs/tree/f0fd61a8dcbd85ab6cacd6fb48bef919c0bb6930),
commit `f0fd61a8dcbd85ab6cacd6fb48bef919c0bb6930` (2026-12-28), MIT license
in `LICENSE`. This maintained commit is later than the 2026-06-04 release.
It includes the upstream ES resizable-buffer implementation and Set methods,
plus subsequent fixes to buffer/TypedArray operations, regular expressions,
parser, allocation, and module identities. The source `VERSION` in that
commit is `2026-06-04`; the Git pin, not this version string, determines
provenance.

The previous vendored source was the 2025-09-13 release `fa628f8` plus the
Stasis differences in the prior release. This update does not copy new
JavaScript features from V8, introduce a native JIT, use a Chromium process,
or add a separate host-side JavaScript execution heap.

Local changes to the pinned upstream source:

- `quickjs.c`: reapply Stasis Wasm stack checking including the underflow-safe
  arithmetic and every-entry check; realm-specific bounded job scan and
  explicit termination cleanup. These preserve Stasis worker isolation and
  checkpoint limits. Retain upstream's new reference-count helper and
  native module identity by import attributes (the prior typed-JSON control
  prefix is no longer necessary). Guard the Atomics waiters declaration and
  cleanup when atomics is excluded; use the WASI libc usable-size function
  to retain real allocation accounting for the upstream arena allocator.
  Carry the same upstream RegExpBuiltinExec legacy-state update through
  the native nonfunctional `String.replace` fast path (which otherwise
  bypasses the new native statics and regresses existing application tests).
  Correct the overbroad field-name early error using the same upstream
  adjacent method guard: instance `prototype` fields are legal; static
  `prototype`, uncomputed `constructor`, and private `#constructor` remain
  forbidden as required by ECMA-262 ClassElement early errors.
  Backport the maintained MIT [QuickJS-ng PR1554](https://github.com/quickjs-ng/quickjs/pull/1554)
  (commit `cd9a04566aeb02cda14dcbaa67c0383894fbb990`) so an internally
  consumed module body rejection is tracked as handled; the externally
  visible import rejection remains reported normally. Additional donor
  license is in `LICENSE.quickjs-ng`.
- `quickjs.c` and `quickjs.h`: `JS_StasisArrayBufferViewInfo`, read-only native
  view metadata for the existing structured clone codec. It distinguishes
  length-tracking vs fixed-length views without resizing or running JS
  getters, rejects detached/out-of-bounds views and returns actual backing
  buffer identity. No native buffer implementation is rewritten.
- `dtoa.c`: unused `setjmp.h` excluded from the portable Wasm build (existing
  Stasis adaptation).
- `guest/build.sh` uses the new upstream `__EMSCRIPTEN__` guards, ensuring
  interpreter dispatch instead of computed goto and excluding OS-thread
  Atomics, whilst explicitly restoring the Wasm stack guard. The upstream
  optional experimental native Intl/Temporal implementation is not enabled;
  the existing portable Intl implementation remains in the guest bootstrap.

The new native allocator/heap layout and Wasm image are **not binary-compatible
with prior guest snapshots**. The existing guest-image SHA256 check covers both
Wasm bytes and guest bootstrap; Node and Rust reject older saved guest images
rather than treating their bytes as a new heap. The container/host ABI is not
changed and snapshots produced by the new image still use its same-image
cross-process restore path.
