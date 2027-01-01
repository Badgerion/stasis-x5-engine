# Resumable nested WebAssembly

Stasis links the validated, fuel-metered Wasmi interpreter 2.0.6 into
its own QuickJS guest WASM. A parsed module, executable representation,
store, globals, function tables, memory, and JavaScript import references
therefore reside inside the same outer guest linear memory that Stasis
snapshots. Calling a restored nested export does **not** instantiate a
separate host VM, replay initialization, or reload its binary. The Node
and Rust hosts use the same compiled guest image.

The main and dedicated Worker realms expose WebAssembly.Module,
Instance, validate, compile, instantiate, compileStreaming and
instantiateStreaming, numeric function imports and exports, exported
Memory.buffer/grow, numeric exported Globals, and bounded exported 32-bit
funcref Tables (length, get, set, grow using null or same-instance functions). Multiple numeric
returns, i64 BigInt values, genuine internal functions/tables, memory
growth, and traps are interpreted. The buffered streaming APIs require
an actual successful application/wasm Response. Inline frames do not
gain this capability or new external I/O merely by existing.

The JS-owned memory buffer is synchronized to/from the interpreted memory
on export and import boundaries, including reentrant calls into the same
instance. Buffer copies avoid stale pointers when the interpreter grows
memory. Successful explicit Memory.grow detaches the previous JS buffer.
The retained instance and references are marked by QuickJS GC; imported
functions and old snapshots have no implicit host I/O authority. This is
a bounded numeric/core Wasm subset, not full JS WebAssembly API parity:
standalone/imported Memory, Table, globals or externref imports, externref
tables, cross-instance function/table references and reentry, SIMD and threads, and streaming compilation
over partial input are not implemented.

Validation is on, with Wasmi strict module limits; input is capped at 2 MiB,
eight module handles and at most four live instances per outer guest, one
memory per instance with a default ceiling of 16 MiB, bounded table elements
and function references, 512 nested Wasm
frames, and a 512 KiB interpreter value stack. The bounded fuel allowance
is 500 million units per top-level nested invocation, shared across a
one-billion-unit outer guest checkpoint. Reentrant calls use the caller's
existing fuel rather than resetting it. No nested WASI imports are linked.
The outer WASI filesystem preopen calls return EBADF, not real filesystem
access. QuickJS still has separate bounded stack, instruction and job budgets.

The guest build uses the pinned Rust crate lock in guest/nested-wasm,
rustup target wasm32-wasip1, and the existing WASI SDK. The interpreter
adds no runtime npm dependency. The exact changed guest/bootstrap hashes
reject incompatible old snapshots as before.

Verification includes actual numeric Wasm calls, a mutable global, indirect
function table call, i64 exports, memory view changes and growth, synchronous
JS imports with same-instance reentry, fuel traps and out-of-bounds traps,
cold-process state restoration and native worker restoration. The exact
Node → Rust → Node guest image is exercised. The opt-in Svelte parser
benchmark compares the deployed wasm-bindgen parser's binary AST bytes
against V8's native WebAssembly on two authored JS inputs, including one
new parse after restore; downloaded third-party bytes are not committed.

The captured deployed parser binary was 549,039 bytes. Two valid,
authored JavaScript programs yielded identical SHA-256 hashes of the
binary AST in Stasis and native V8; the second program was parsed in a new
process after restoring the original nested module/instance. This proves
genuine execution of the deployed parser, not merely exposing a
WebAssembly-shaped object. The deploy's separate full compiler/preview
gate is measured independently.


A subsequent live run used the real Svelte playground's original compiler
worker and srcdoc protocol (the optional same-source native Rust layout
reference provider was selected for the long public run). The bundler
produced **Hello world!**, bound input value `world` and `clicks: 0`.
A real preview click advanced it to 1, then the full 42,403,060-byte
snapshot preserved the compiler workers, iframe, DOM and live state.
In a distinctly new OS process, the exact same button object and preview
state were present before any new tick; a second click advanced it to 2.
No injected compiler output or host compiler substituted for the public
site's own Worker. The original authoring model and actual preview
interaction are distinct from browser-wide pixel/layout parity.

The stronger end-to-end gate also passed. After the cold restore (2,768 ms),
the original button changed from `clicks: 1` to `clicks: 2`. A genuine
CodeMirror contenteditable input changed the source initializer from
`world` to `restored`. The deployed compiler rebuilt through its own
Worker and parser, and after 115 cooperative turns the Result iframe
rendered **Hello restored!** with the bound input value `restored` and
`clicks: 0`. A new button click advanced it to 1. The bounded microtask
checkpoint reported one recoverable limit during recompilation and the
next checkpoint continued; no application substitution was used. The
harness returned `DEPLOYED_COMPILED_PREVIEW_PASS`. This proves real
compiler-to-preview resumption on the captured deployment; it does not
claim universal Wasm API, Chromium rendering, or website parity.

## Explicit nested-memory policy and SQL.js

The embedding host can opt in to a larger **page-aligned** nested-memory
ceiling (16–64 MiB), without changing the 16 MiB default. The full
configured allowance is reserved for every live instance, including
modules with unexported memory. Their total reservation cannot exceed
64 MiB, equal to the old default 4 × 16 MiB allowance: 32 MiB allows
two concurrent instances, 64 MiB allows one. The interpreter and JS
memory mirror both consume outer guest memory and can add snapshot cost.
This is not an overall outer-heap or tenant-process resource limit.

In Node, opt in on creation and supply the same authorization on restore:

```js
const policy = { nestedWasmMemoryBytes: 32 * 1024 * 1024 };
const engine = await createEngine(policy);
// ... run the page ...
const snapshot = engine.snapshotFull();
const resumed = await restoreEngine(snapshot, policy);
```

The corresponding Rust APIs are
`create_engine_with_nested_wasm_memory`,
`create_base_image_with_nested_wasm_memory`,
`restore_engine_with_nested_wasm_memory` and
`Pool::new_with_nested_wasm_memory`. The existing APIs remain default-only.
The native selection function is not installed in page JS or worker realms.
A different policy on restore (including restoring an explicitly enlarged
image with default settings) fails with
`nested-wasm-memory-policy-mismatch` before evaluating page code. Pool
checkout revalidates the restored policy; rejected instances are discarded.

The public SQL.js browser GUI's original worker binary has an initial
SQLite memory of 338 pages (21.125 MiB). Under the explicit 32 MiB policy,
the actual deployed GUI, CodeMirror editor, worker, Emscripten glue and
downloaded 688,280-byte SQLite Wasm binary ran a genuine local
`CREATE TABLE / INSERT / SELECT` and rendered a result of 20 in tab 1.
After cold-process restoration of the exact saved editor and result tab,
another UI Execute inserted 22 into the same database, and the newly
rendered tab 2 showed SUM = 42. The old result remained 20, no worker/guest
errors or unhandled rejections were reported, and no application output
or SQLite functionality was substituted. The observed full snapshot was
6,923,839 bytes and restored in 665 ms; the outer heap was approximately
85 MB during the first run. These are captured-run observations, not
general performance guarantees. Reproduce with:

```sh
sh bench/realworld/run-expanded.sh sqljs
```

This probe opts in to the 32 MiB nested-memory policy; all other expanded
cases use the default unless explicitly configured. The default-policy
structural diagnostic remains a valid resource-denial test. Arbitrary
Emscripten extension loading, arbitrary cross-instance table/reference
sharing, and standalone WASM tables remain outside this subset.

### Function arity and constructor semantics

Exported functions and functions retrieved through the supported function
table expose `length` from the actual Wasmi function signature, not the
length of the JS forwarding closure. They are callable but not constructible.
The signature metadata and same-instance reference identity survive cold
restoration and the Node/Rust host boundary. This does not relax numeric
call signatures, table limits, memory or fuel policy.

The earlier SQLite Fiddle worker gate got past its exported-function arity
check. A disposable diagnostic of its unmodified worker code traced the
next failure to its Emscripten function-table setup: it attempts to insert
a function not owned by the same nested Wasm instance. That is explicitly
rejected by the existing safe table boundary. At that stage SQLite Fiddle itself had not
passed a query/resumption gate; SQL.js still did. Full cross-instance
function/JS callback table integration requires an additional safe
interpreter boundary design, not simply deleting the check. The narrower
stateless adapter solution and subsequent real Fiddle gate are below.

## Stateless, validated direct import function adapters

A narrow cross-instance capability covers the actual stateless adapter
shape used by SQLite's unmodified jsFuncToWasm glue: an input no larger
than 512 bytes, with exactly one numeric function type, one function
import of that type, and one direct export of function index zero.
Only the type/import/export sections are permitted; Wasmi validates the
entire module before the exact signature is retained. The classifier
does not treat modules with code, memory, globals, tables, start,
multiple imports/exports, or other section types as adapters.

This module has no executable instructions or independent runtime state;
its only exported operation is that exact typed imported JS callback.
Stasis therefore retains a branded native function adapter (callback
and numeric ABI), instead of reserving a separate interpreter store.
Direct calls perform Wasm numeric argument/result conversion, including
i64 BigInt and f32 rounding, and remain nonconstructible. An adapter
inserted into an exported funcref table is linked as a genuine typed
Wasmi host Func *inside that destination store*. The interpreter handles
indirect-call type checking and dispatch. Its native owner tracks and
marks the adapter callback, while a snapshot-local reference cache
preserves table.get identity across cold restoration. The normal
synchronous Wasmi Caller boundary synchronizes destination memory
and permits existing same-instance reentry into its actual exports.
No Func handle from a foreign store is inserted, and arbitrary
cross-instance Wasm exports or cross-instance reentry remain refused.

Tiny validated adapter modules and callback objects have separate
bounds (256 live adapter module handles, 128 adapter compilations
per outer checkpoint, 1024 live callback adapters, and 1024 bindings
per destination instance). The existing 8 ordinary module handles,
4 ordinary compilations per checkpoint, 4 instances, full per-instance
memory reservation and total 64 MiB memory ceiling are unchanged.
The existing Wasmi reference, table, execution fuel and recursion
limits still apply. A module with actual Wasm state continues to
reserve ordinary instance memory; no quota is inferred from an
exported-memory-only view. This subset is intended for real
Emscripten/SQLite import-reexport callback wrappers, not arbitrary
cross-store function/table aliasing.


### Actual SQLite Fiddle shell query and cold database continuity

The current public sqlite.org/fiddle deployment's original
fiddle-module.wasm is 1,474,517 bytes, SHA-256
b32041d1570ee5f1af44e82aa8876d8dd14e3e1d1aa32fe06236902c4313a293.
Its original fiddle-worker.js and fiddle-module.js (853,913 bytes)
load the genuine SQLite shell version 3.55.0. Its own jsFuncToWasm
constructs the validated direct-import-reexport shape described above;
actual Wasmi destination-store callbacks now support this without
additional memory-reserving Wasm instances. The next real UI check,
jquery-terminal's keyboard feature detection, is supported by
KeyboardEvent WebIDL attributes on the prototype, with realm-local
branded values retained across restore.

The strict gate uses the original UI's Toggle view and Run controls
and actual SQL commands, not a replacement database or output:

\`\`\`sh
python3 bench/realworld/prepare.py sqlite
node bench/realworld/sqlite-fiddle.mjs freeze
node bench/realworld/sqlite-fiddle.mjs restore
\`\`\`

In the branch-proven run, the actual worker was ready in 10 turns.
Run created a table, inserted 20 and rendered the native SQLite shell
box result SUM(n) = 20 in 8 turns. The 10,135,086-byte snapshot held
the database, callback references, worker, input, output and original
Run button. The distinct-process restore took 3,519 ms under concurrent
load. The original worker and DOM objects were identical; another
real Run inserted 22 and rendered SUM(n) = 42 in 8 turns while keeping
the old result 20. Zero worker/UI errors, zero bounded checkpoint
errors, and zero source-resolver or network calls occurred during
restore. The ordinary default nested-memory authorization remained
unchanged. These are measured branch observations, not general
performance claims. The test asserts actual SQL database continuity
and does not claim arbitrary native extensions or all SQLite UI APIs.

The typed adapter regressions exercise real call_indirect, genuine
signature-trap behavior, callback exceptions, same-store reentry and
memory synchronization, two distinct destination stores, table.get
identity, and cold closure preservation. A Node/Rust/Node test uses
the same guest snapshot through both native host implementations.
