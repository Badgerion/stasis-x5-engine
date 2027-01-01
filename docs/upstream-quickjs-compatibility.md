# Maintained QuickJS upgrade: implementation and verification

Base Stasis release: `8b76b7d4967c819c4b7b014d73d0078f7b28bdf7`.
Engine donor: Bellard QuickJS `f0fd61a8dcbd85ab6cacd6fb48bef919c0bb6930`
(2026-12-28; includes the June 2026 resizable-buffer and Set methods, and
later fixes). Native module rejection handling also borrows maintained
QuickJS-ng PR1554 commit `cd9a04566aeb02cda14dcbaa67c0383894fbb990`.
Both MIT license texts are included in the npm package. See
[`guest/quickjs/STASIS-UPSTREAM.md`](../guest/quickjs/STASIS-UPSTREAM.md)
for all local departures from donor files and exact provenance.

Built using official WASI SDK 35.0 with Rust 1.101.0 `wasm32-wasip1`
unchanged nested interpreter. The final guest artifact SHA256:
`fcf230cb32a63ddb9311c51fb7af030e7f062678f747610ceb1b33afc12609a3`.
The previous image SHA256 was
`1843ac9a6db36a7ecc688080448f1bd2697c0c20bdfdc576d626ce40739cff90`.
An actual snapshot of a running old packaged guest was offered to the new
packaged Node host and refused with `guest-image-mismatch`. Old and new
images intentionally do not share native heap layouts. No snapshot format
or host ABI weakening is required.

## Native behavior, not capability stubs

- The actual engine prototype has resizable ArrayBuffer, ArrayBuffer
  transfer/resize, and complete Set operations from upstream C source.
  Existing worker structured-clone graphs retain real resizability and
  backing identity; a small read-only C view descriptor preserves automatic
  length tracking and refuses detached/out-of-bounds views before transfer.
  Reentrantly invalidated graph transfer is atomic (sender remains attached).
- Stack checks, bounded per-realm job scans, realm termination cleanup,
  memory-admitted Wasm heap, host response caps, and original worker semantics
  remain in place; actual WASI usable-size accounting enables GC accounting
  with the donor's arena allocator. The donor's native URL+attributes module
  identity makes Stasis's previous typed JSON prefix workaround unnecessary.
- A genuine original Figma Prototype startup diagnostic identified an
  engine-independent parser defect: `class C { prototype=1 }` rejected by
  both the initial maintained QuickJS and independently inspected QuickJS-ng
  parser. Node's actual interpreter accepts it. The corrected generic early
  error retains static prototype, uncomputed constructor, private constructor,
  and computed static prototype rejection; it permits valid instance fields.
- The new upstream native RegExp legacy statics exposed a native `replace`
  optimization that consumed a match without updating statics. The correction
  reuses the donor's native successful-match update in that exact fast loop.
  The bootstrap uses descriptor detection, not a getter that can throw before
  any successful match. This preserves preexisting application expectations
  without adding a fallback for the upgraded engine.
- Dynamic import of a throwing module with an attached rejection handler
  previously emitted a false additional unhandled rejection for the native
  consumed internal body promise. The licensed donor patch balances that
  notification while externally unhandled imports remain visible exactly once.

## Verified evidence

Final exact provided artifact, Node packaged host:

```sh
node --test --test-concurrency=2 test/upstream-quickjs.test.mjs test/regexp-legacy.test.mjs
```

**8/8 passed, 0 failures:** five new test groups (Set/RAB including
resize/zero-fill/transfer guard, structured clone + OOB invalidation atomicity,
actual live RAB/Set/worker queue across fresh OS process, class early-error
comparison against Node oracle, consumed vs unhandled module rejection) and
three prior RegExp/SVG/UnicodeSets groups. The fresh-process test restores
actual live view references, lengths, original RAB contents, worker transfer
ownership, and then grows the resumed backing buffers and continues the real
worker's message handler.

Initial upgraded artifact, before the three narrow corrections:

- 54 tests of existing worker, MessageChannel and packaged host safety plus
  focused RAB and RegExp: 53 passed; sole failure was the now-repaired native
  String.replace capture-state error. The exact final targeted RegExp
  file passes. Stack limits, bounded microtasks, pool isolation, worker
  pressure relief, realm queues and classic cross-origin source policies all
  passed in this initial upgraded image.
- 14/14 network guest + framework resumption + nested Wasm tests passed.
- Both actual original Figma public entrypoints (Design and Prototype)
  executed and passed their original three-script browser capability gate
  with explicit experimental software WebGL2 opt-in. The gate returned true
  and preserved the original live location, versus the old unsupported
  browser redirect; no app canvas yet. Default still rejects missing WebGL2,
  correctly. This uses original exact public app HTML captured in PR30, with
  recorded hashes and no app modifications. This result is a capability gate
  only, not Figma rendering/interaction/cold resumption compatibility.

The new `crates/stasis-x5-engine/tests/upstream_quickjs_resume.rs` Node→Rust→Node
regression is prepared for the combined candidate host run. The full Test262
corpus selection, combined Node/Rust suites, and real heavy apps require
separate exact merged-candidate evidence; do not infer their pass from these
local targeted tests. The initial selected Test262 run (separate agent) passed
397/400 runnable cases; two consumed-module-rejection failures are addressed
by the final donor fix, and the third is an intentionally unsupported import
attribute in the Stasis host policy, rather than a reason to weaken that policy.
