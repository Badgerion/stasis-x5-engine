# Stasis Engine

Freeze a running JavaScript runtime. Revive it in another process.

Research-stage engine, not production code yet. Can a JavaScript runtime be frozen,
serialized, destroyed, and restored in a different process with closures,
listeners, framework state, and object identity intact?

Approach tested here: QuickJS compiled to WebAssembly (via
`quickjs-emscripten`), where the entire engine heap lives in WASM linear
memory. A snapshot is a copy of that linear memory. Restore is a fresh WASM
instance, deterministic host-function re-registration, then overwriting linear
memory with the snapshot bytes.

## Run

```sh
npm install
node experiment.mjs        # 100 restore cycles, incremental diff, growth, cross-process
node preact-test.mjs       # Preact hooks state across 10 restore cycles
node host-order-test.mjs   # host registration order mismatch hazard
node scale-test.mjs        # snapshot economics at 1/5/20 MiB guest state
```

Results from the Dec 28, 2026 run are in `results.json` and
`REPORT.md`. Numbers are measured on one x86_64 Linux machine, Node v24.

## Headline findings

- Private closure counter, event listeners, DOM-ish object identity, and a
  pending promise survived 100 destruction/restoration cycles, fresh WASM
  instance each cycle.
- Preact `useState` component state survived 10 restore cycles and kept
  updating.
- Cross-process restore works, with a catch: Emscripten writes argv into the
  heap, so allocation addresses depend on program name and arguments. Restore
  must normalize `arguments: []` and `thisProgram`, or wrapper pointers
  mismatch the snapshot and restore crashes or corrupts.
- Host functions are not in the snapshot. The guest heap stores host-ref ids;
  registering host functions in a different order on restore silently binds
  ids to the wrong functions. The host table is part of the snapshot format
  and must be versioned and verified.
- Raw snapshot is the full linear memory (16 MiB minimum here), mostly zeros.
  Brotli compressed a small-state snapshot to about 74 KiB. One click changed
  250 bytes across 9 pages; XOR plus brotli incremental was 429 bytes.
- Realistic guest state compresses far worse: 5 MiB of page-like objects
  produced a 1.9 MiB brotli snapshot and took about 330 ms to compress.
  Restore itself was 15 to 74 ms across tested sizes.

## Status

Experiment only. No integration with hollow production. Open questions:
ARM/x86 portability (untested, no ARM machine available), QuickJS performance
on real site bundles, guest-side DOM implementation cost, snapshot encryption
and integrity, and reconciliation with an external world that does not freeze.

Apache 2.0.
