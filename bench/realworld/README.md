# Real-site resumption smoke test

Opt-in, public, read-only integration tests for Stasis. Populate or reuse a local cache of live HTML,
script, and CSS resources; run the shipped guest; perform actual feature
actions; freeze the heap; restore it in a different OS process without
rerunning the boot scripts; perform a new action. A pass requires the app's
state to be visible after restore and change in response to the new action.

```sh
sh bench/realworld/run.sh w3 todo todo-vue todo-svelte react vue svelte hn calc excalidraw desmos stopwatch
# To reuse the exact captured inputs rather than downloading again:
STASIS_REALWORLD_REUSE_CACHE=1 sh bench/realworld/run.sh w3 todo
```

The local output directory `realworld-results/` contains downloaded public
sources, snapshots, manifests and outcome JSON. It must not be committed.
No credentials, authenticated requests, or external mutations are used.
The module resolver is restricted to the page's own HTTPS origin;
static script/CSS extraction permits specific known asset CDNs only.
No implicit redirects or cross-origin runtime transport. Third-party analytics
are intentionally omitted. Use disposable machines for third-party scripts.
Sites change over time; remove or move the local output directory for a fresh capture. This is a constrained smoke-test shell, not a complete
browser, and cannot establish pixel parity. Excalidraw checks its actual Rectangle tool, saved scene and pixel hash.
Scene-only progress is PARTIAL_SCENE_PASS; full rendering errors remain
failures. Desmos now uses its dedicated real graph rendering/resumption
feature gate (below). Svelte playground and stopwatch require a similarly
verified feature-level action before counting as full site passes.

For repeatable, no-network application regression tests, run
`node --test test/framework-resume.test.mjs`. These use pinned actual production
React, Vue and Svelte distributions with local fixture UI/response data rather
than changing public website resources.

## Worker and canvas public workloads

Run the two phases as distinct OS processes:

```sh
node bench/realworld/mdn-worker.mjs freeze
node bench/realworld/mdn-worker.mjs restore
node bench/realworld/canvas-breakout.mjs freeze
node bench/realworld/canvas-breakout.mjs restore
```

The MDN example must complete a queued real Worker message after restore,
then handle another UI action without reloading its script. Breakout must
restore exact bitmap and game state, animate, and respond to actual new keyboard
input. Each downloads the original published app code locally; nothing from
the third-party resources is distributed in the repo. Use
`STASIS_REALWORLD_REUSE_CACHE=1` on the freeze step to reuse captured assets.

## Desmos plotted graph resumption

```sh
sh bench/realworld/run.sh desmos
# Or run the exact two-process proof against the prepared assets:
python3 bench/realworld/prepare.py desmos
node bench/realworld/desmos-graph.mjs freeze
node bench/realworld/desmos-graph.mjs restore
node bench/realworld/report.mjs desmos
```

The actual math Worker and Canvas 2D renderer produce a red parabola,
restore the identical graph bitmap and calculator/canvas/context instances,
and add a green line after resumption. The test verifies colored pixels near
mathematically expected graph coordinates plus the app's own evaluator
analysis, not just the expression model or a changed canvas hash. See
[Desmos graph readiness](../../docs/desmos-graph-readiness.md).

## IndexedDB notes and Svelte editor model

Run the MDN database test in distinct processes:

    node bench/realworld/mdn-indexeddb.mjs freeze
    node bench/realworld/mdn-indexeddb.mjs restore

The actual note form, transaction, cursor and delete handlers execute; the
post-restore object store is read back to verify the real committed record.

For the public Svelte playground editor model:

    python3 bench/realworld/prepare.py svelte
    node bench/realworld/probe.mjs svelte freeze
    node bench/realworld/svelte-editor.mjs freeze
    node bench/realworld/svelte-editor.mjs restore

This verifies the original CodeMirror model, not just DOM text. A browser-style
contenteditable mutation and input event are delivered, the actual document
model changes, and the same editor view restores and accepts the next edit.
Caret geometry and iframe preview are separate, unproven features.

## Actual deployed Svelte compiler and nested Wasm parser

```sh
python3 bench/realworld/prepare.py svelte
STASIS_SVELTE_COMPILE=1 STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/probe.mjs svelte freeze
node bench/realworld/nested-wasm-parser.mjs freeze
node bench/realworld/nested-wasm-parser.mjs restore
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/svelte-compiled.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/svelte-compiled.mjs restore
```

The parser gate compares binary AST output with native V8 WebAssembly from
the exact public wasm-bindgen binary delivered by the deployed playground.
The separate compiled preview gate waits for the site's original worker
compiler/bundler and Result iframe to produce the heading, input and
counter; it checks a real click, cold-process state identity, another click
and a real CodeMirror editor change that triggers recompilation. Neither
gate injects a substitute application bundle. If the live site or its
resource graph changes, capture fresh inputs; a failed readiness gate is
not a full feature pass.

Optional comparison/acceleration for local development: build
`cargo build --release --example native-layout-json -p stasis-x5-engine`
and set `STASIS_REALWORLD_NATIVE_LAYOUT_HELPER` to that executable on both
probe and preview phases. This invokes the exact same native Rust layout
code in an explicitly selected synchronous host provider. It does not
replace the default packaged layout.wasm or skip any DOM/layout calculation;
timings using the helper are not Node default-provider timings.

## Expanded application matrix

```sh
sh bench/realworld/run-expanded.sh
STASIS_REALWORLD_REUSE_CACHE=1 sh bench/realworld/run-expanded.sh codemirror lit jquery
```

The expanded runner checks additional public applications and keeps going
after failures. CodeMirror verifies the actual document, history and exact
editor instance; the historical 2048 game verifies real keyboard-driven
grid and tile state. SQL probes require actual local database queries and
results, not just a mounted editor. Other entries report diagnostic
readiness until their feature is proven. See the [observed baseline and
prioritized incompatibilities](../../docs/expanded-application-verification.md).

## Deployed Next application interactions

```sh
python3 bench/realworld/prepare.py react markdown
node bench/realworld/next-hydration.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/next-hydration.mjs restore
node bench/realworld/dillinger-drafts.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/dillinger-drafts.mjs restore
```

These exercise the actual deployed React docs outer-site theme controls
and optional router transition, and actual Dillinger local document
creation/title/save controls. They do not report a Sandpack iframe
gallery, Monaco editor, or markdown preview pass. See
[the Next hydration evidence](../../docs/next-hydration.md).

### Optional cooperative-clock deployed Svelte compiler probe

The normal wall-clock harness remains the default. For expensive real
site layout/worker checkpoints, the Node host can advance a deterministic
clock at each explicit task turn via the engine's existing host-clock
option. This prevents unrelated host CPU latency from advancing every
guest timer, without modifying any application source or replacing a
guest/browser API. Clock epoch and step are recorded with each snapshot;
restoring with a missing or different clock configuration is rejected.

The optional early startup checkpoint verifies that the original
CodeMirror editor contains the original `$state('world')` model, then
captures as soon as this actual editor is mounted, rather than processing
an arbitrary 31 turns before the stricter compiler gate. It is
**not** a compiler/preview success. The original deployed compiler
must still create the real Hello world preview, accept an actual
button click, preserve it across a cold boundary, accept a further
click, process an original editor interaction, recompile and run the
new Hello restored component, and accept a click there.

```sh
python3 bench/realworld/prepare.py svelte
export STASIS_REALWORLD_COOPERATIVE_CLOCK_MS=30
export STASIS_REALWORLD_REUSE_CACHE=1
STASIS_SVELTE_COMPILE=1 STASIS_SVELTE_EARLY_CHECKPOINT=1 node bench/realworld/probe.mjs svelte freeze
node bench/realworld/svelte-compiled.mjs freeze
node bench/realworld/svelte-compiled.mjs restore
```

Public source and network captures may be reused locally; create fresh
snapshots of the current guest and bootstrap. For a strict compiler pass,
require the independent `DEPLOYED_COMPILED_PREVIEW_PASS` result, inspect
checkpoint errors and report them if present. The experiment is a
deterministic scheduling/functional test, not a wall-clock performance
benchmark. The existing wall-clock path still covers actual wall-clock
scheduling separately.

**Exact PR21 regression result (2027-01-01):** The guest/runtime
at `9047cd79e51d647e8c8bd0427e4800743c551301` passed
`DEPLOYED_COMPILED_PREVIEW_PASS` using the optional 30 ms cooperative
clock, original public Svelte 5.64.0 package and Wasm parser captures,
and same-source native layout helper. No prior snapshot was reused.
The bootstrap checkpoint required one explicit turn; all six original
startup scripts completed without step errors or rejected promises.
The original actual isolated Result frame rendered Hello world!,
input world, clicks:0 at compiler turn 45. The original button click
changed clicks to 1, and we froze a 34,755,078-byte snapshot. A separate
OS process restored exact frame state and the original button object in
1,917 ms, clicked to 2, edited the actual CodeMirror source from world
to restored, and rebundled the original compiler. Turn 43 of the
recompilation produced Hello restored!, input restored, clicks:0; the
new real compiled button then changed clicks to 1. No synthetic preview
was injected. Each compiler phase encountered one recovered guest
microtask checkpoint-limit error; this is a completed functional gate,
not a zero-error or wall-clock performance certification.

**Exact PR23 regression result (2027-01-01):** The public PR23 runtime
at `4d83669f59650fc379086a02fc2af393e72608fe`
(tree `cec0711f028e737b7438d2d5c9dadc3aa35cc526`) passed the same
`DEPLOYED_COMPILED_PREVIEW_PASS` gate after the native typed Wasm
adapter and Promise-job pressure changes. No runtime source, binary,
or prior snapshot was reused or modified: only the optional
cooperative-clock harness and original public source/response captures
were reused. This run used the **packaged portable native layout Wasm**
(no external native helper), and the 30 ms cooperative host clock.
Packaged guest SHA-256:
`375f56830839ea1d3be1876c0a654528e3a4181cac2a8dac72b8388c2ea4106d`;
packaged layout SHA-256:
`da196f8c603633f5e0b7253413604994a8e205233182c5ba96b1c7c24361b9fd`.

The actual CodeMirror editor mounted in one bootstrap turn (PID 6),
six original startup scripts succeeded, and no bootstrap step errors
or dropped/unhandled rejections were recorded. Bootstrap snapshot:
6,021,098 bytes. The deployed original Svelte 5.64.0 package and
549,039-byte worker Wasm parser response were processed; the real
isolated Result frame rendered Hello world!, input world, clicks:0
at compiler turn 45. Clicking the real compiled button changed clicks
to 1. A new 34,751,823-byte full snapshot (PID 15) had SHA-256
`5e81fd00d49b9580d346fe44e6e2e8da70f639937916c800ca101ab0cfa05906`.

A separate OS process (PID 23) restored the exact frame state and
original button reference in 2,963 ms, immediately clicked to 2,
and performed the real CodeMirror beforeinput/input edit world→restored.
The original deployed compiler rebundled the changed source; turn 43
produced Hello restored!, input restored, clicks:0. Clicking the new
real compiled button changed clicks to 1. No fabricated preview or
application logic was used. The original public package, version
resolution, and Wasm parser response bodies were served by the
existing cache-aware GET-only harness. Each compiler phase again
encountered one recovered bounded guest microtask checkpoint-limit
error. The strict actual preview workflow completed with exit code 0;
this is a functional exact-runtime regression, not a zero-error,
wall-clock performance, or whole-browser parity certification.
