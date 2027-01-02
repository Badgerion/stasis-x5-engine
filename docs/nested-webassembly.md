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

Standalone unshared memory32 and one owned memory import per instance are supported.
A standalone Memory can bind to one real Wasmi Store, and any exports of that
import retain the same JS identity. The original buffer is populated by Wasmi
data segments before start callbacks. The declared maximum remains part of
import subtyping, independent of the physical allocation policy. Other-store
sharing is rejected explicitly rather than copied into independent memories.

The JS-owned memory buffer is synchronized to/from the interpreted memory
on export and import boundaries, including reentrant calls into the same
instance. Buffer copies avoid stale pointers when the interpreter grows
memory. Successful explicit Memory.grow detaches the previous JS buffer.
The retained instance and references are marked by QuickJS GC; imported
functions and old snapshots have no implicit host I/O authority. This is
a bounded numeric/core Wasm subset, not full JS WebAssembly API parity:
standalone imported Table, globals or externref imports, externref
tables, cross-instance memory/function/table references and reentry, SIMD and threads, and streaming compilation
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


### Experimental bounded large nested modules

The default remains unchanged. A host must explicitly select
`experimentalLargeNestedWasm: true` (Rust: `experimental_large_nested_wasm`)
and admit at least 512 MiB of outer guest memory. This option is part of
the admitted snapshot/pool policy; a different host setting cannot restore
the image. It permits a module larger than 2 MiB, up to 32 MiB, with
one live large module and one large compile attempt per engine checkpoint.
Small modules retain the ordinary strict Wasmi path. Large module preflight
uses pinned upstream wasmparser to constrain counts, individual code bodies,
locals, decoded operators, names, element/data segments and table/memory
descriptors. Wasmi itself then fully validates the source (lazy translation,
not lazy validation). Actual Wasmi StoreLimits cap memory and tables: the
existing physical per-instance memory ceiling remains 16–64 MiB, the total
reservation ceiling remains 64 MiB, and the larger table/reference cap is
32,768. The ordinary 500-million nested execution fuel limit is unchanged.
A declared memory32 maximum of 65,536 pages is not permission to physically
allocate 4 GiB. The true maximum is retained for import type matching.

Imported Memory maintains its own buffer before instantiation. A failed
start preserves actual Wasmi writes/growth back into that object and releases
the Store binding. A standalone memory counts against the existing memory
reservation cap. JS views see writes at each synchronous boundary; grow(0)
also detaches the old buffer. This is still a mirror implementation, not
complete native WebAssembly JS ABI parity: standalone or bound memory buffers
are not protected by a dedicated ArrayBuffer detach key from user-driven
transfer, and cross-Store imports, shared memory and memory64 are unsupported.

An original public Figma prototype capture is measured by
`bench/realworld/figma-nested-wasm-compile.mjs <local-decoded-capture>`.
The script checks the exact SHA-256 before supplying bytes to the actual
Stasis guest, not a host VM. It reports module validation and metadata only.
No imports are invented and no actual application rendering or instantiation
is inferred from it. Third-party captured bytes are not committed.

Measured on the independent guest rebuilt with official Rust 1.101.0 and
WASI SDK 35 (`guest.wasm` SHA-256
`6c3b26481576036d10f3640d4acac68b410201d9bcc0120f153503eead8a2698`):
12 targeted Node tests passed (three new owned-memory and large-profile
cases plus nine existing execution/resumption/worker/adapter cases), zero
failures and zero skips. The real fixture's data segment, start callback,
JS and Wasmi writes, successful/failed memory growth, old view detachment,
identity, failed-start rollback and cold OS-process restore all passed.

The exact original Figma decoded capture was 30,411,604 bytes, hash
`825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d`.
All bytes reached the guest in 52,986 ms on the measured run. The profile's
bounded structural preflight succeeded; genuine Wasmi validation then
rejected `legacy exceptions support is not enabled (at offset 0xbbcb3)`.
There was no validated Figma module, instantiation, rendering or resumption.
The pinned Wasmi engine has no exception-handling configuration switch or
legacy try/catch translator implementation; bypassing validation cannot
add that execution semantics. See [upstream Wasmi feature matrix](https://github.com/wasmi-labs/wasmi/blob/main/README.md).
The Figma admission profile is therefore necessary but insufficient. Keep
this actual failure distinct from the ordinary passing Wasmi regression gate.

### Independent replacement-engine feasibility (legacy EH)

[WABT 1.0.42](https://github.com/WebAssembly/wabt/tree/ff0ef7e0009402740c805a9744c09b05be063e48)
implements legacy try/catch/catch_all alongside modern try_table. Its actual
C++ interpreter was built unmodified with official WASI SDK 35 into an
independent 2.1 MiB reactor, SHA-256
`e8bf61f131d0eac4d6a2d69a1c1737970e0fc23e23e4c8faf78709ccc864b368`.
The source-verified standalone diagnostic does not change the Stasis guest:

```sh
# WABT upstream pinned release, separately checked out
sh bench/realworld/wabt-legacy-eh-proof/build.sh /path/to/wabt /path/to/proof-output
# Optional already authorized exact decoded local Figma capture
node /path/to/proof-output/proof.mjs validate /path/to/prototype-wasm.decoded
```

A 100-byte authored legacy exception fixture had first passed a native
browser-style V8 WebAssembly oracle. WABT guest execution of exactly that
fixture imported real memory and a host callback, threw and caught a tagged
numeric exception, preserved imported memory identity, writes and growth,
and captured a raw outer 16 MiB linear-memory image. A distinct process
restored the image into the same reactor without reconstructing or starting
the inner module; the original function then caught a new tag and returned
30 (29 + 1), invoked the callback exactly once, retained prior memory bytes
and grew memory again. The exact original public Figma capture also fully
validated in the standalone WASI interpreter: 820 imports, zero callbacks,
6,940 ms, 312,082,432 bytes allocated outer linear memory (within 512 MiB).
No imports were invented or bound, no actual Figma execution/restore or
rendering was claimed. The third-party capture, generated snapshot and
interpreter binary are not committed.

WABT is a reference/fidelity-first interpreter rather than an already
production-hardened replacement for the Wasmi embedder. Its ordinary
`Thread::Run()` executes unbounded loops; `Run(int)` exists but is not wired
through public calls/start. Its memory growth uses the declared descriptor
and vector allocation, without the Wasmi StoreLimits physical clamp. A
catchable JS host throw is also distinct from WABT's ordinary HostFunc trap
return; Emscripten catch_all cannot be replaced with a trap or fake value.
A production integration must implement bounded allocation and shared
fuel across start/reentry, separate actual/declared memory limits, correct
trap versus imported JS exception semantics, JS handle lifetime and realm
binding, table references, and cold cross-host regression. This diagnostic
only proves the upstream interpreter can run inside portable linear memory
and validate original bytes, not that those integration requirements are met.

Another plausible upstream is WAMR 2.4.6
(`0fa421193212b3fb45c7f59ec53662cc2851fcc7`), whose
[feature matrix](https://github.com/wasm-micro-runtime/wasm-micro-runtime/blob/main/doc/stability_wasm_proposals.md)
explicitly enables the legacy exception proposal in the interpreter. But its
published runtime-host architecture list does not include wasm32-wasi, and
its native callback ABI and instruction meter require a port audit. In
particular the upstream metering issue
[#5139](https://github.com/wasm-micro-runtime/wasm-micro-runtime/issues/5139)
identifies per-entry rather than aggregate fuel accounting. WABT's tested
WASI build is a more concrete portable next step. Neither a native host JIT
nor rewriting the original application module satisfies portable resumption.

A second independent **fixed-fixture-only** WABT experiment exercised
initial bounded embedding semantics. A small version-specific patch adds
Store-owned shared fuel, value/reentry limits, per-memory physical growth
cap separate from the declared maximum (checked before native vector
resize), table cap, weighted memory bulk/growth cost, and catchable
host-tag propagation into the real interpreter's `DoThrow` path rather
than treating a JS exception as a successful return or a core Wasm trap.
It is intentionally not an arbitrary module loader. Reproduce it with:

```sh
sh bench/realworld/wabt-legacy-eh-proof/build-bounded.sh \
  /path/to/clean-wabt-1.0.42 /path/to/new-bounded-proof-output
```

The independent patched reactor SHA-256 was
`0ed81e8f498710209e4020c8f137458ad16dcfc77fd0f6ab18784821628430e7`.
The 177-byte authored fixture matched the native V8 oracle for its numeric
tag, an actual throwing JS callback caught via legacy catch_all, and an
ordinary unreachable trap that catch_all does not catch. The portable
interpreter then proved:

* a start function stuck in a real infinite loop stopped with fuel error;
* an ordinary export stuck in a real infinite loop stopped with fuel error;
* a genuine callback reentered the same Store and could not reset fuel,
  and the nested spin consumed the shared fuel to zero;
* a failed JavaScript callback was signaled as an opaque tagged exception
  and reached the actual legacy catch_all, returning 99. Unreachable still
  trapped rather than returning 99;
* the actual imported memory retained 65,536 pages as its declared maximum
  while physical growth was rejected beyond three pages; successful growth
  through the Wasm opcode kept the genuine previous-page return;
* distinct OS-process restore of 16 MiB raw outer memory retained prior
  bytes and memory size. The restored module caught another real callback
  error, resumed the original tagged function, preserved bytes and grew
  again, with no new inner instantiation or replay.

The proof callback bridge deliberately uses a fixed scalar exception token
in its authored fixture. It does **not** yet preserve arbitrary JS exception
object identity, JS tag identity, uncaught JS rethrows, or the QuickJS GC
marking and finalization contract. The patch bounds the demonstrated Store
resources, but does not replace production resource admission for arbitrary
untrusted modules: total memory/table reservations over multiple objects,
parser/translation allocation quotas and OOM recovery, weighted cost of
all expensive opcodes and exception unwinding, imported typed references,
all call/return/reentry variants and native cross-host integration need
additional tests and review. The fixed fixture harness is isolated and not
linked into the normal Stasis guest; no unchecked backend fallback exists.

### Staged legacy-EH Module validation in the actual guest

The standalone WABT proof is now followed by a **validation-only** guest
increment. It vendors only the pinned Apache-2.0 interpreter/validator
source subset and links the actual WABT code into the same QuickJS guest.
There is no new host/WASI import. The existing Wasmi path remains the
normal execution backend. A host must explicitly select both
`experimentalLargeNestedWasm: true` and `experimentalLegacyNestedWasm: true`
(Rust fields `experimental_large_nested_wasm` and
`experimental_legacy_nested_wasm`) with the previously admitted 512 MiB
outer memory. Both authorization bits are verified on cold restore and
included in pooling identity. A regular module never selects the new path
just because Wasmi rejects it. Selection requires actual decoded deprecated
legacy EH operators; bounded wasmparser structural and full feature validation
runs before WABT compiles it. One retained/attempted legacy module shares the
existing large-module quota, including for a small legacy fixture. Modern
try_table/exnref, imported or exported tags, nonnumeric signatures and
unsupported features are not admitted by this narrow diagnostic profile.

The actual Module retains genuine WABT translated code and metadata in the
guest and can be snapshotted; attempting to instantiate it returns an
explicit LinkError indicating the execution adapter is not admitted. It
never routes to a host VM, fabricates imported functions, or returns a fake
Instance. This is a staged validation boundary, not a completed renderer or
production alternate interpreter. In particular, C++ allocation failure
must still be treated as an outer guest failure; it is not a recoverable
inner module allocation error. A separate production execution admission
must enforce per-store and aggregate budgets and address full JS exception
object retention and rethrow, callback identity and table get references.

### Experimental alternate execution candidate

A third authorization bit `experimentalLegacyNestedWasmExecution: true`
(Rust `experimental_legacy_nested_wasm_execution`) additionally requires
768 MiB of outer memory. Validation-only legacy mode is still a distinct,
reauthorized profile; ordinary Wasmi remains the default. The execution
candidate binds an actual WABT Store to the imported memory object and uses
its real interpreter for numeric, typed table references and indirect
calls. The C bridge retains actual QuickJS `JSValue` roots as bounded opaque
host-exception tokens (maximum 64 simultaneously retained), so a legacy
catch_all consumes real callback failures, numeric Infinity and object
identity survive uncaught rethrow, and core Wasm traps stay noncatchable.
The token is released on interpreter exception collection, not replaced with
an error message. Same-store reentry invokes another interpreter thread
with the same Store's current fuel; it does not restart the budget.

The candidate retains a single alternate Store and the existing 64 MiB
aggregate memory reservations across backends, 16–64 MiB physical memory
per Store, 32,768 table elements per table (at most two admitted tables),
32,768 stable reference handles, 32,768 numeric/value slots, 512 interpreter
call frames, 16 reentrant interpreter threads, 65,536 Store objects and one
50-million-unit fuel cap per top-level alternate invocation. The outer
checkpoint's existing aggregate nested budget remains. Bulk memory/table
work and legacy unwind handlers are additionally metered. Declared memory
max remains independent of physical allocation and is never blindly
allocated. No replay, host VM or untrusted native function pointer is used.
The complete production readiness bar still includes arbitrary allocation
failure handling (outer OOM is fatal rather than a recoverable inner trap),
all reference types/tag exports/imports, shared memory, broader all-opcode
metering/conformance and cross-host native regression. The original Figma
renderer must still link its actual imports and produce genuine pixels; the
new interpreter tests do not substitute for that application gate.

Actual packaged-guest execution proof (`guest.wasm` SHA-256
`b99e170a55c799ef55668efd405996d7dfb3208e91d476a88d17d8634fc3a331`):
three new runtime tests plus the prior validation-only profile regression
passed (4/4, no skips). The separately verified native oracle used a
304-byte authored module. The original WABT execution in Stasis—not a
host VM or replay—passed numeric tagged throw/catch, real JS callback
catch_all, exact Infinity/undefined/object uncaught and rethrow identity,
actual imported memory identity/start writes/growth/detachment, same-store
funcref get/indirect calls and typed adapter identity, mutable global,
callback reentry and its shared fuel stop, and a cold separate-process
restore. A separate start-spin module exhausted fuel and released its
owned memory binding; an actual i64 BigInt callback roundtrip preserved
`-9007199254740993n`/`-9007199254740994n`. The explicit execution bit was
reauthorized on restore. The Node→Rust→Node regression is also specified
in `nested_wasm_resume.rs`; the native Rust combined gate is separate.
The original application's genuine imported callback map, public static
transport and authorized scene/session remain separate uncompleted gates.

On the initial execution-enabled candidate, the actual unchanged original
Figma module also passed native WABT validation with all three trusted
profile bits set. The measured run transferred 30,411,604 bytes in
97,332 ms under concurrent load, completed validation in 14,151 ms,
returned the exact 820 imports/2,921 exports, and reached 777,715,712 bytes
of outer linear memory under the explicit 768 MiB admission. No import was
invented, bound or executed. The original native serialized WABT instruction
stream was separately measured at 108,498,072 bytes in the isolated WASI
proof. The WABT source/bytecode is not rewritten. The high-water mark is a
reason to select at least 1 GiB explicitly for genuine app linking until
memory allocation and integration performance are measured, not permission
for an unbounded allocation. For this diagnostic:

```sh
node bench/realworld/figma-nested-wasm-compile.mjs \
  /path/to/authorized-decoded-capture --legacy-execution-admission
```

The follow-up efficiency/safety increment reserves WABT serialized instruction
storage from validated decoded operator/branch/body counts (10 bytes/operator,
32 per branch target, 64 per code body, capped 160 MiB) rather than letting the
large vector repeatedly double. It does not use an app-specific magic size,
trust a JS-provided size, change bytecode or skip validation. Native Store
collection is batched for ordinary exceptions but promptly releases retained
JS exception roots and charges bounded object/table/reference scans against
the outer checkpoint. Actual mirrored memory bytes also consume fuel per KiB
(shared Store fuel during callbacks, outer checkpoint allowance otherwise).
Mandatory state publication after a Wasm call/trap preserves actual writes and
drains the allowance; an unadmitted subsequent inbound copy is rejected.
The four execution and validation-only regressions passed with the rebuilt
`5fe80f9b718887c372a1e276bc7d0d8bb41ca09ce095e3359299744b40741925`
guest, including exact callback exception identity, reentry, source module
state continuity, native table references and real `compileStreaming` of
an authored `application/wasm` Response promise (`bodyUsed === true`). A
malformed legacy module is rejected before native WABT translation.

The optimized exact original direct benchmark passed again at 132,676 ms
transfer (under concurrent load) and 14,019 ms validation, with exact
820/2,921 metadata. Observed outer high-water remained **777,715,712 bytes**
under 768 MiB, so the bytecode pre-reserve did not demonstrably reduce that
metric and does not justify a smaller actual-app admission. It bounds and
avoids repeated vector allocation work but higher-level guest allocator
high-water must be measured separately.

Native memory growth generation closes an additional measured legacy-Store
compatibility gap. V8 genuinely detaches the previous JS ArrayBuffer even
when the inner Wasm instruction `memory.grow(0)` succeeds. WABT now counts
every successful real Memory::Grow (including zero pages) and the C mirror
uses that native generation, not a guessed byte-length change, to detach
and recreate the view. Failed growth leaves the generation and view intact.
Failed start copies back native bytes **and** generation before releasing
the memory binding. The generation and mirror epoch survive the same outer
snapshot and cold OS-process restore. New tests matched V8 for successful
zero-page opcode growth and failed start after zero-page growth; the actual
Stasis tests also assert view detachment after fresh-process restore and
unchanged view on failed growth. The existing ordinary Wasmi opcode
zero-page detach remains a separate upstream-hook compatibility gap; this
patch does not fabricate a Wasmi generation or rewrite that engine.

Five focused actual WABT runtime/validation tests passed after the rebuild
(`a8e3b4ae2d27d6dbf8e91b9c624187e05dadabcf3bf5a5ec9b973d797ad8848c`),
zero failures or skips. The previous twelve ordinary Wasmi regression tests
passed on the initial execution-enabled guest; the combined native host
regression remains separately gated.

**Exact original via real buffered stream Response:** the same hash-bound
30,411,604-byte original capture was also passed through the actual guest's
bounded `ReadableStream` and `Response` with `application/wasm`, then
`WebAssembly.compileStreaming(Promise.resolve(response))`; `bodyUsed` was
explicitly asserted true. The proof uses the already authorized local byte
capture, not a fake successful network result or a rewritten application.
The exact efficiency guest (`5fe80f9b...`) returned native WABT Module
metadata with 820 imports/2,921 exports; measured transfer 134,777 ms under
concurrent load, Response consume/validation 3,703 ms, outer high-water
1,025,376,256 bytes under explicit 1 GiB. It is genuine streamed-Response
consumption followed by bounded full compilation, not incremental engine
translation or an actual live fetch. No imports were bound and no renderer
execution or pixels are inferred. Reproduction:

```sh
node bench/realworld/figma-nested-wasm-compile.mjs \
  /path/to/authorized-decoded-capture --legacy-execution-admission \
  --stream-response --outer-memory-mib=1024
```

The optional `--guest-wasm-path` pins the independently verified guest
artifact during parallel rebuilds. The real original application's larger
public fetch and much larger pre-existing JS heap still require the
separately admitted host transport and actual combined app gate.
