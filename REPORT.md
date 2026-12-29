# Hollow Runtime Snapshot Experiment

Date: 2026-12-28
Status: local experiment complete, separate from hollow production
Machine: x86_64 Linux, Node v24.22.1
Stack: quickjs-emscripten 0.32.0, RELEASE_SYNC variant, QuickJS in WebAssembly

## Verdict

Viable as a mechanism, with strict conditions. A QuickJS heap inside WASM
linear memory can be copied, the instance destroyed, and the heap restored
into a fresh instance in a fresh process, with closures, listeners, framework
state, object identity, and pending promises intact. Restore is fast
(median full cycle about 20 ms at small state). The hard problems moved, they
did not vanish: snapshot size and compression cost at realistic state,
host-table determinism, allocation determinism, security of restoring a raw
heap, and an external world that keeps moving while the runtime is frozen.

## Mechanism

Snapshot is a byte copy of WASM linear memory (`HEAPU8`). Restore:

1. Instantiate the same WASM binary with linear memory pre-sized to the
   snapshot. Growing memory from JS after instantiation detaches Emscripten
   heap views and breaks string conversion, so final size must be set at
   instantiation via the loader `wasmMemory` option.
2. Normalize Emscripten program identity: `arguments: []`,
   `thisProgram: 'hollow-snapshot'`. Without this, argv strings written into
   the heap shift allocation addresses between snapshot and restore
   processes, wrapper runtime/context pointers mismatch the restored heap,
   and restore fails with WASM table errors. This was observed directly:
   the same restore code under a different filename failed, and passed after
   normalization, including under a renamed entry file.
3. Create context and re-register host functions in identical order.
4. Overwrite linear memory with snapshot bytes. Existing wrapper handles now
   point into the restored heap at the same addresses.

## Results against success criteria

| Criterion | Result |
|---|---|
| Private counter, 100 cycles | Pass. Fresh instance each cycle, counter reached 102 as expected (2 before snapshot, plus 100 listener increments). |
| Event listeners | Pass, 100/100 cycles. Button listener incremented click count and closure counter after every restore. |
| Framework state | Pass with Preact. `useState` counter rendered count:12 before snapshot, then 13 to 22 across 10 restore cycles, updating through the captured setter each time. React itself was not run; Preact hooks are the same closure and component-instance state shape. Real ReactDOM would additionally need a DOM host implementation inside the guest. |
| DOM identity | Pass, 100/100 cycles. `getElementById('btn') === btn` and parent links preserved. DOM here is guest-side objects; host-side DOM objects would not be in the snapshot. |
| Pending promise | Pass. Promise created before snapshot, resolved after restore, `.then` ran and updated state. |
| Incremental snapshot | One click changed 250 bytes across 9 x 4 KiB pages. Page-diff payload 36 KiB raw, 11 KiB brotli. XOR against base plus brotli: 429 bytes. Incremental requires retaining the base snapshot. |
| Cross-process | Pass. Separate Node process restored from snapshot file, counter 102 to 103, identity true. |
| Memory growth | Pass. 20 MiB guest allocation grew snapshot to 25.2 MiB; restore pre-sized memory and read data back correctly. |
| ARM/x86 portability | Untested. No ARM machine or qemu-aarch64 available. Theory is favorable: the snapshot is a wasm32 linear-memory image, little-endian by spec, pointers are 32-bit offsets, and the same WASM binary runs on ARM hosts. Allocation determinism and host-table rules would still apply. This needs a real ARM test before any claim. |

## Measured economics

Small state (counter, DOM shim, listeners, promise):

| Metric | Measured |
|---|---|
| Raw snapshot | 16 MiB (initial linear memory, mostly zeros; 105,179 nonzero bytes) |
| Gzip | 101,399 bytes, about 65 ms |
| Brotli q5 | 75,419 bytes (73.7 KiB), about 38 ms |
| Snapshot copy | about 16 ms |
| Instantiate fresh module plus context | about 18 ms |
| Full restore, interact, snapshot cycle | median 20 ms, p95 62 ms, max 81 ms over 100 cycles |
| Storage, 1,000 tabs brotli | about 72 MiB |
| Storage, 100,000 tabs brotli | about 7.0 GiB |
| Storage, 100,000 tabs raw | about 1,562 GiB |
| Data moved per cycle, full brotli both ways | about 147 KiB |
| Data moved per cycle, incremental page-diff | 36 KiB raw, 429 bytes XOR+brotli with base retained |

Larger guest state (page-like objects with text, prices, tags):

| Guest state | Raw snapshot | Brotli | Brotli time | Restore time |
|---|---|---|---|---|
| 1 MiB | 16 MiB | 451 KiB | 90 ms | 15 ms |
| 5 MiB | 16 MiB | 1,940 KiB | 332 ms | 34 ms |
| 20 MiB | 40 MiB | 7,510 KiB | 1,135 ms | 74 ms |

Reading: restore is cheap, compression is the tax. At 5 MiB guest state,
brotli costs about 330 ms and still leaves a 1.9 MiB snapshot. Per-action
full snapshot plus compression would dominate hollow's current act budget.
Incremental diffing is therefore not an optimization, it is the design:
base snapshot once, then per-action XOR or page diffs in the hundreds of
bytes to tens of KiB range for small interactions. Changed-page detection
here was a full memory compare; a production version needs dirty-page
tracking or a cheaper diff to avoid scanning 16 MiB per action, though the
scan itself was inside the measured cycle times above.

Comparison against hollow rebuild baselines from Dec 28 work: Peak Design
rebuilt act 10.7 s, keeper-live 619 ms, BBC perceive about 2 s. Snapshot
restore at small state (about 20 ms cycle) is far below rebuild, but that
comparison is unfair in hollow's favor today: hollow rebuild runs Happy DOM
plus site bundles in V8, this experiment restores a tiny QuickJS heap with a
toy DOM. The honest claim is narrower: heap restore itself is not the
bottleneck. Getting a real page's state into a guest heap, and keeping the
snapshot small, is.

## Hazards found

1. Host table is part of the format. Guest heap stores host-ref ids. Same
   registration order restored correctly; swapped order silently bound
   `alpha()` to BETA and `beta()` to ALPHA. No error. A production format
   must version and hash the host table and refuse mismatched restore.
2. Allocation determinism is fragile. Argv normalization was required.
   Environment strings, loader options, binary version, and registration
   sequence are all load-bearing. Snapshot metadata must pin binary hash,
   loader options, host table hash, and memory size.
3. Restore is code execution. A snapshot is a raw heap containing function
   objects, closures, tokens, form values, and private messages. Tampered
   snapshots are arbitrary code and memory corruption. Requirements:
   authenticated encryption at rest and in transit, per-profile isolation
   keys, expiry, deletion that actually destroys base plus diffs, and
   integrity verification before restore. Never restore a snapshot from an
   untrusted source.
4. The external world does not freeze. Seat holds expire, carts change,
   tokens rotate, sockets die. Snapshot restore preserves internal state,
   not external consistency. Reconciliation on resume, the same
   check-before-repeat discipline as selective replay, remains required.
   Mechanism C complements B, it does not replace it.
5. Host resources are explicit or absent. Timers, sockets, file handles,
   and host DOM objects live outside linear memory. Anything the guest
   needs after restore must be re-registered deterministically or rebuilt.
   Pending guest promises survived; a promise waiting on a host socket
   would need the socket layer re-established and its state reconciled.

## What this does not prove

- QuickJS performance and compatibility on real site bundles. No JIT,
  different spec coverage than V8. Hollow's classic and module runtimes,
  layout, and DOM would need to run guest-side to be snapshotable, which is
  a large port.
- ARM restore, phone-node migration, or browser-host restore.
- Snapshot size for a real page. Toy state compressed to 74 KiB; 5 MiB of
  realistic objects took 1.9 MiB. A real app heap could be larger and less
  compressible.
- Long-lived snapshot stability across binary upgrades. Assume snapshots
  die with the binary version that made them.

## Recommendation

Keep C as a dedicated research track, now with evidence it works at the
mechanism level. Next experiments in order:

1. ARM restore test, same snapshot file, ARM Node or browser host.
2. Real bundle test: run a production framework bundle plus a guest-side
   DOM implementation, measure heap size, snapshot size, and interaction
   latency against V8.
3. Incremental format: base plus XOR diffs with dirty-page tracking,
   measure per-action bytes on a multi-step task.
4. Snapshot envelope: metadata pinning, authenticated encryption, expiry,
   and refusal on mismatch, tested by tampering.

Do not integrate into hollow production yet. B, selective replay, remains
the shipping continuity mechanism; C is the candidate defining technology
if bundle performance and snapshot economics survive contact with real pages.
