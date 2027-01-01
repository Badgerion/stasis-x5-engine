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
