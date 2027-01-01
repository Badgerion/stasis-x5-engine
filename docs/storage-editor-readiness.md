# Storage, worker networking and editor stabilization

This increment extends the native guest without adding a runtime npm
dependency or an external browser process.

- [Snapshot-owned IndexedDB](resumable-indexeddb.md) supports real transactions,
  version upgrades, object stores, indexes, keys, cursors and structured clone
  within bounded engine-local storage. Commits and rollback are actual state
  changes. Pending requests and their callbacks survive checkpoint restore.
  Browser-wide persistence across independent engines, shared disk and worker
  IndexedDB are not supplied.
- [Worker Fetch/XHR](network-bridge.md) uses the same durable page/worker request
  lease ledger. Explicit host policy opt-in is required; origin, CORS, mutation
  and credential constraints are still checked. In-flight results and native
  worker promises persist; cancelled/terminated workers cannot receive late
  completions or silently re-dispatch leases.
- Real HTML fragment bogus-comment anchors and Comment.nodeValue are restored
  to DOM semantics. The virtual document has a focus state and explicit host
  setter. This eliminates actual framework hydration/startup failures.
- The native layout engine implements CSS clamp as max(MIN,min(VAL,MAX)).
  Inverted bounds are valid CSS and no longer panic the WASM layout module.
  A captured real Svelte split-pane layout that previously trapped now completes.

## Verified real deployed applications

- [MDN IndexedDB notes](https://mdn.github.io/learning-area/javascript/apis/client-side-storage/indexeddb/notes/):
  original form adds first note, freezes with a second write still pending,
  fresh process commits the queued write, original Delete button removes
  first note, and cursor-rendered list plus actual store readback contain only
  the second record. This is a feature pass, not simulated DOM state.
- [Excalidraw](https://excalidraw.com/): original rectangle controls and bitmap
  rendering still pass fresh-process resumption. The previous missing
  IndexedDB library migration/persistence rejections no longer occur in the
  same anonymous workload; third-party analytics remain deliberately denied.
- [Svelte playground](https://svelte.dev/playground/hello-world): the previously
  aborted route now mounts the actual CodeMirror editor. A contenteditable
  edit changes its genuine internal document model, snapshot and cold restore
  preserve that same editor view and its text, and another edit commits.
  Caret measurement (Range.getClientRects) and the compiled preview iframe
  are not yet fully implemented. This is a **model-level editor pass** rather
  than a claim of complete visual/editor parity.
- The prior W3C tabs, React/Vue/Svelte TodoMVC, Calculator.net, MDN worker app
  and Breakout game feature gates continue passing.

Real HTTP worker tests also validate the local loopback transport with actual
requests completed once after cold restore, plus Node → Rust → Node transfer
with top-level await. No public site source or heap images are committed.

Next gates include complete editor text geometry/preview, broader locale data and Desmos startup/layout performance, persistent browser-wide databases, worker storage and remaining
graphics/rendering parity. Trusted host operations still need external
resource limits.
