# Release-blocker stabilization

This increment improves Stasis as a portable, snapshotable browser runtime.
It does not replace a full browser engine or assert production-wide parity.

## Shipped

* [Runtime safety](runtime-safety.md): a bounded WASM/QuickJS stack, interrupt
  and microtask budgets, real error diagnostics, native classic-script source
  URLs, and trap poisoning/disposal in both hosts. No invalid trapped instance
  is reused in the pool. The original 256-call reproducer passes; excessive
  recursion becomes a recoverable guest error in both Node and Rust.
* [Browser compatibility](browser-compatibility.md): actual framework-required
  DOM types, input reflection, SVG, adoption/import, inline handlers, URL
  identity and explicitly authorized dynamic script and stylesheet loading. This fixes the
  original framework startup failures without injecting application state.
* Secure Web Crypto randomness: the Node and Rust hosts register a reserved
  entropy capability backed by the OS. Integer typed-array views and the
  65,536-byte quota are enforced; fresh entropy is obtained after restoration
  and forks. `crypto.getRandomValues` and v4 `crypto.randomUUID` are supported.
  SubtleCrypto is not implemented, and this does not supply browser secure
  context/CSP enforcement.
* Guest Performance timing with a persistent time origin, monotonic elapsed
  time on the explicit host clock, user marks and measures. New document
  transfer resets the origin; restore retains it. The entry buffer is bounded.
  Resource/navigation timing and PerformanceObserver are not implemented.

All capabilities are guest-resident or explicit host functions. No Chromium,
remote browser, or runtime npm dependency is added. New test-only dependencies
are pinned in package-lock. The changed host table and guest image fingerprint
intentionally reject snapshots from the previous incompatible guest build.

## Release gates and real public applications

`npm test` includes real production React, Vue, and Svelte packages. Each
fixture updates reactive state, leases a pending fetch, freezes to disk, exits
the process, restores in a different process without boot replay, delivers the
leased response exactly once, and performs another UI action. Its native
geometry changes from 120 to 130 pixels, while the previously existing element
remains identical. The fixture uses a controlled response, independently of
the public-site HTTP checks.

`sh bench/realworld/run.sh w3 todo todo-vue todo-svelte calc` exercises the
publicly deployed sites' own assets. Observed feature passes during this
increment:

* React, Vue, Svelte TodoMVC: add a task via the actual input and Enter events;
  freeze, restore without script replay, mark the prior task complete and add a
  second task. Both items and checkbox state survive.
* W3C ARIA tab example: active tab and event listener survive, then next
  selection works.
* Calculator.net: real inline button handlers retain an unfinished expression
  and complete it to the displayed result 23 after process restoration.
* TodoMVC's actual `learn.json` public XHR lease is an independent test via
  `bench/realworld/pending-network.mjs`: complete the originally pending
  callback after restore; no automatic replay and duplicate completion refused.

These are feature-level passes, not a claim that every widget or site feature
is implemented. Captures may drift as sites deploy; the harness stores source
hashes, uses isolated processes and explicit read-only HTTP authorization,
and intentionally does not publish downloaded website code or snapshots.
It exits nonzero for unproven features instead of treating encoding a snapshot
as success.

## Remaining release blockers

Public app boot remains incomplete on complex sites. The newer WASM runtime
moves Desmos past the original trap, but browser API and graphics coverage
remain incomplete; Excalidraw now passes a real rectangle drawing/restore flow, though IndexedDB and broader feature parity remain open.
Hacker News Search and React docs may exceed shell/layout time budgets;
Vue docs' iframe-based REPL still needs nested browsing contexts and actual
editor interaction tests. A fresh Svelte playground loaded 31 resources
with the dynamic stylesheet scheduler, then hit the real missing Worker API.
Dedicated worker execution and real editor-model resumption are now available; caret geometry and compiled iframe preview remain open. See [worker and canvas readiness](worker-canvas-readiness.md). Real
production application coverage must be widened beyond the passing task,
tab and calculator flows before declaring full browser reliability.

The execution poll budget is cooperative, not a hard wall-clock SLA.
An optional [process-supervised Node session manager](host-sessions.md)
now adds external operation deadlines and explicit active admission,
including termination of noncooperative host callbacks. The direct Node and default Rust engines retain their cooperative guest execution limits.
Rust also offers an opt-in Wasmtime epoch deadline for guest execution,
with trap retirement and prior-checkpoint recovery; blocking native host callbacks
require process supervision. Neither is an RSS ceiling or OS sandbox. The next gate is successful real search and broader complex
application resumption (including editor/canvas), bounded external resources
and a conventional-browser comparison. Keep Hollow's existing fallback for
unproven sites.

## Current alpha checkpoint

The original three functional-alpha gates now have concrete evidence:
bounded/recoverable runtime execution, real React/Vue/Svelte application
interaction, and complex cold resumption (Worker/IndexedDB, Breakout,
Excalidraw, and the deployed Desmos graph). The stricter Desmos gate waits
for its genuine math evaluator and samples mathematically expected
painted curve coordinates before and after a fresh process restore; it
is not a claim of pixel-perfect visual equality with Chromium.

Opaque inline sandbox frames now execute in a distinct resumable realm,
with data-only postMessage, no implicit external I/O, and a trusted host
inspection API. The deployed Svelte playground's actual srcdoc handshake
is preserved. A separately compiled real Svelte component fixture verifies
reactive input/clicks and recompiled mounting inside the frame after cold
restore. The deployed site's own compiler now uses the in-guest nested WebAssembly
interpreter for its real wasm-bindgen parser, after retrieving public npm
metadata and tarballs through the bounded gzip stream path. A full initial
bundle rendered the real Hello world preview and accepted a click, then
restored that exact iframe and accepted another click in a fresh process.
An actual CodeMirror edit then triggered a fresh compilation and rendered
Hello restored!, whose new counter accepted a click. See [nested WebAssembly](nested-webassembly.md) for the precise feature
gates and remaining browser-compatibility limits.

Production hardening should proceed within Stasis itself: enforce exact
snapshot build compatibility and safe rejection of old heaps, measure
tenant isolation and per-session resource ceilings, and expand real-site
regressions. Do not treat this alpha coverage as a production-wide
Chromium replacement or change downstream Hollow integration prematurely.
