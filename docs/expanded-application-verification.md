# Expanded public application verification

Run on 2027-01-01 UTC against Stasis main `5b851b5` (the post-alpha
guest and packaged Node host). This is an opt-in compatibility and resumption
screen, **not** a Chrome-equivalence claim. No runtime changes accompany it.

## Reproduce

```sh
npm ci
npm test
sh bench/realworld/run-expanded.sh
# Or rerun selected applications from the same captured inputs:
STASIS_REALWORLD_REUSE_CACHE=1 sh bench/realworld/run-expanded.sh 2048 codemirror sqljs jquery lit
```

Use a disposable machine. The harness captures real public HTML, script and
CSS assets. It executes the unmodified application code against the packaged
guest and default native layout provider. It allows bounded anonymous HTTPS
GETs only, uses the existing scoped module resolver, and opts in to worker
networking for SQL workloads. Third-party scripts/assets outside its explicit
scope, redirects, authentication, and server mutations are not supported in
this harness. No site code or snapshot is redistributed. Use a clean
`realworld-results/` directory to capture a new deployment; the capture
script reuses existing local downloads until removed. Sites can change.

A feature pass requires real application state, a fresh OS process, the
preserved state before any ticks, and a further application action that
changes the expected state. A script error, missing resource, uninitialized
UI, timeout, or an unchanged restored page is not a feature pass. The
diagnostic-only cases intentionally have no pass rule until a concrete
feature can be exercised. The runner preserves per-phase logs, exit codes,
JSON observations and snapshots in the ignored results directory and
continues after failed cases. Its nonzero exit means at least one case is
not proven, not necessarily a regression.

## Results

119/119 existing JS tests passed. Of 17 additional or previously unproven
public-entry workloads, two feature-level tests passed, 14 restored a snapshot
but did not establish the intended feature, and one timed out before
snapshot creation. One feature pass uses the original 2048 implementation
from the historical deployment (which now redirects visitors to the modern
website); that is **not** a pass of the current canonical site.

| Workload | Outcome | Evidence / limiting observation |
|---|---|---|
| [CodeMirror 5 autocomplete demo](https://codemirror.net/5/demo/complete.html) | Feature pass | Actual editor commands altered the model and view. The identical editor instance, text, undo history and rendered lines restored. Undo removed the pre-freeze edit; a different edit was applied afterwards. |
| [Original 2048](https://gabrielecirulli.github.io/2048/) | Legacy implementation feature pass | Real keyboard input changed the saved grid and tile DOM, both resumed exactly, and a new key changed them again. Navigation to the modern site was not followed; the historical HTML still ships the original game scripts. |
| [Modern 2048](https://play2048.co/) | Not proven | Runtime stylesheet `insertRule` and global `CSS` unavailable. Pixi-based game not established. |
| [jQuery UI Datepicker](https://jqueryui.com/resources/demos/datepicker/default.html) | Boot blocked | jQuery 3.7.1 initialization needs `document.implementation.createHTMLDocument`. |
| [Lit TodoMVC](https://todomvc.com/examples/lit/dist/) | Boot blocked | `CSSStyleSheet` missing while finalizing styles; actual custom-element input did not mount. |
| [Backbone TodoMVC](https://todomvc.com/examples/backbone/) | Capture blocked | Published HTML references six CSS/JS dependencies returning HTTP 404, including Backbone, Underscore and jQuery. Do not count this as an engine incompatibility. |
| [React docs gallery](https://react.dev/learn/state-a-components-memory) | Not proven | Performance measurement reported a missing mark and Next route rendering cancelled. Gallery did not mount; investigate lifecycle and resource scheduling. |
| [Vue examples](https://vuejs.org/examples/#todomvc) | Not proven | Page fetched real same-origin resources; no todo input mounted in the bounded interaction window. Cause undetermined. |
| [Hacker News Algolia](https://hn.algolia.com/) | Timeout | 100s freeze timeout; second traced 90s attempt reached script execution and timed out there. No snapshot or search continuity claimed. |
| [Timeanddate stopwatch](https://www.timeanddate.com/stopwatch/) | Boot blocked | Stopwatch script reported `not a function`; no actual Start button mounted. Advertising scripts were also incomplete. |
| [JS Paint](https://jspaint.app/) | Boot blocked | Its real jQuery 3.4.1 dependency hit the same `createHTMLDocument` error; additional missing `parent` reference. No drawing canvas mounted. |
| [OpenStreetMap](https://www.openstreetmap.org/) | Boot blocked | Same jQuery `createHTMLDocument` error; Turbo custom-element callback also failed. No map tiles or zoom controls mounted. |
| [Mermaid Live](https://mermaid.live/) | Boot blocked | Svelte UI encountered undefined `HTMLMediaElement`; no editor mounted. |
| [Dillinger](https://dillinger.io/) | Not proven | Landing-page hydration failed at a Turbopack/Next `document.currentScript` invariant (null); no editor mounted. Investigate script scheduling, not just the property. |
| [JSON Editor Online](https://jsoneditoronline.org/) | Not proven | Astro bootstrap inline script reported `not a function`; no editor mounted. Cause not isolated. |
| [SQL.js browser GUI](https://sql.js.org/examples/GUI/) | Not proven | Actual CodeMirror editor mounted and SQL button ran; worker fetched the real 688,280-byte Wasm asset but no result table appeared. Separate structural test proves the guest memory ceiling blocks allocation (below). |
| [SQLite Fiddle](https://sqlite.org/fiddle/) | Not proven | Worker source and module loaded, but shell execution returned no visible result in the bounded run. Cause not isolated. |

Two successful feature probes were rerun with strict assertions and the
explicit editor-identity check: original 2048 snapshot 1,244,691 bytes,
restore 298 ms; CodeMirror snapshot 2,621,779 bytes, restore 525 ms. Timings
are single observations, not performance benchmarks; other cases executed
concurrently on the same host. The other 14 restorable snapshots ranged
from ~1.1 MB to ~14.6 MB, but snapshotting a failed boot is not a pass.
A conventional-browser control could not be run on this computer because
the Chromium executable was absent and the replacement download was blocked.

## SQL.js nested Wasm resource diagnostic

The public binary at `https://sql.js.org/dist/sql-wasm.wasm` was downloaded
locally (SHA-256
`6918fd54c1192011b85af0365a819411285bb5579b9ae6a7308778a1750a2765`).
Native V8 and Stasis both compiled the 688,280-byte module; its declared
initial linear memory is 338 pages (22,151,168 bytes / 21.125 MiB), greater
than the Stasis nested memory ceiling of 16 MiB. An explicitly diagnostic
instantiation with imports that throw if called returned:

```text
LinkError: failed to instantiate memory: a resource limiter denied to allocate or grow the linear memory
```

No SQL execution is claimed from stub imports. This proves a resource
constraint independently of the worker's generic fetch/instantiate error;
additional compatibility gaps may remain after changing the cap.

```sh
curl --proto '=https' --max-time 20 --max-filesize 2097152 -fsS \
  https://sql.js.org/dist/sql-wasm.wasm -o realworld-results/sqljs/actual.wasm
node bench/realworld/nested-sql-diagnostic.mjs
```

## Prioritized next work

1. Implement standards-compatible detached HTML document creation and
   associated document APIs. This blocks jQuery UI, JS Paint and
   OpenStreetMap before their own app logic runs. Verify the actual apps,
   not simply whether the property exists. Backbone's broken published
   dependencies require a different verified deployment.
2. Implement usable CSSOM (`CSSStyleSheet`, style.sheet, rule mutations,
   `CSS` namespace and adopted stylesheets) integrated with native live
   layout and shadow roots. Retest Lit and modern 2048, including actual
   styling. Do not use no-op stubs.
3. Investigate browser lifecycle/currentScript, custom-element ordering and
   performance-mark semantics against the actual Next/Astro/Turbo apps.
   Trace long script execution with bounded scheduling instead of simply
   doubling the timeout.
4. Expand the nested Wasm memory limit via explicit bounded host policy,
   accounting against total guest memory and snapshot cost. Verify the
   actual SQL.js stateful database across workers and cold resumption,
   then SQLite Fiddle. Do not remove limits wholesale.
5. Add missing browser interface/realm semantics surfaced by Mermaid and
   JS Paint; retest the actual features. Treat later missing APIs as
   empirical findings rather than adding superficial no-op browser globals.

The three previously verified framework TodoMVC builds and the existing
complex-site alpha gates remain separate positive evidence. This expanded
matrix says where the next engineering work should go; it does not
invalidate those earlier feature proofs or announce production readiness.
Hollow is deliberately outside this work.
