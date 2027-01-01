# Snapshotable opaque inline frames

Stasis supports script-enabled and inert sandboxed `iframe[srcdoc][sandbox]`
without `allow-same-origin`. Each supported frame is a distinct QuickJS
context in the same snapshotable native runtime, with an independent DOM,
globals, prototypes, timers, native text/layout hooks, and data-only message
queues. No page JS functions or host objects cross the context boundary.

- Frames are started cooperatively at a tick; DOM lifecycle and the iframe
  load event fire after the embedded inline classic scripts run. The
  `allow-scripts` sandbox token is required to run parser scripts.
- The opaque child origin is `null`; parent-to-child messages use `*`, and
  child-to-parent messages require `*` or the parent's exact origin. Dispatch
  uses structured clone and the stable source proxy for that frame.
- A frame's `contentDocument` is null; the opaque window proxy exposes only
  `postMessage`. The child similarly has a restricted parent/top proxy.
  Navigation by changing srcdoc/sandbox/src, detachment, or explicit
  reinsertion retires the context and invalidates the old proxy and queues.
- Resources and application host functions are **not** exposed to the
  child. Storage/cookies, network, external scripts, nested workers,
  same-origin access, frame URL navigation, popups/form transport, nested
  frames, and CSP execution semantics beyond refusing inline script startup
  with a frame CSP meta tag are not implemented. Inline frame modules
  requiring external sources consequently fail instead of gaining an
  implicit fetch capability. Native layout and entropy are reserved bounded
  capabilities, not user callbacks.
- A trusted embedder (not JavaScript running in the parent/child page) may
  use Node `engine.evalFrame(id, code)` or Rust `engine.eval_frame(id, code)`
  to interact with the realm, inspect its actual DOM, or drive a click.
  Live frame IDs can be discovered through `engine.eval('__stasisFrameIds()')`.
  The native WASM export rejects dedicated workers and retired contexts.
- The frame source/bootstrap and message bytes, concurrent realms, native
  execution, and cooperative checkpoints are bounded. Frames share the
  existing dedicated-context capacity, and the main JS frame registry
  admits up to eight active inline contexts. The native binary/bootstrap
  fingerprint changes, so previously saved incompatible heaps are refused.

Regression tests cover separate DOM/global state, origin/source matching,
stale routes, inert script blocking, no parent/network/storage capabilities,
live listener closures and messages over cold restoration, and the exact
same WASM image restored across Node/Rust/Node.

A separate actual-compiler regression compiles an authored Svelte component
with the installed official Svelte compiler, bundles its real client runtime,
and posts that bundle through the frame message channel. It verifies bound
input, native heading geometry, click counter, exact DOM identity and counter
continuity across a fresh process, then sends a newly compiled component and
verifies a fresh reactive mount. This fixture is not the deployed playground's
own WASM-dependent bundler. The deployed December 31 public playground
successfully fetched its real version metadata and Svelte npm tarballs
through the opt-in anonymous CORS broker, then requested its wasm-bindgen
parser (`bindings_wasm_bg-*.wasm`). [Nested WebAssembly](nested-webassembly.md)
now executes that actual parser in the dedicated Worker realm. The live
playground produced and mounted its original compiled preview, and the
iframe's counter resumed in a distinct process. A real editor-triggered
recompilation subsequently rendered Hello restored! and the new button
worked. No precompiled fixture
substitutes for that application's worker.

The actual public playground's Result srcdoc startup and original parent
message handshake separately pass after cold restore: the real injected
style element, message listener and focus handlers are retained, and the
site's own `catch_clicks` command installed a child body click handler. Run
`node bench/realworld/svelte-frame.mjs` after capturing and freezing the
playground with the matching build and default anonymous read scope.
This check does not assert a compiled heading.
