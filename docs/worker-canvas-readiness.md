# Worker, canvas and input stabilization

This increment adds real dedicated worker realms, software Canvas 2D, local
binary objects and stateful pointer input to the portable Stasis guest. Both
hosts load the same guest binary and bootstrap. Existing snapshot build
fingerprints deliberately reject snapshots made against an incompatible
older guest.

## Dedicated Workers and structured cloning

See [resumable workers](resumable-workers.md). Separate native QuickJS
contexts in one WASM heap preserve worker-local globals, closures, modules,
timers, pending messages and structured-clone data. ArrayBuffer transfers
detach only after successful copy/queue preparation; unsupported transfer
objects fail explicitly. Workers are cooperatively scheduled on explicit
ticks, not background OS threads. They do not inherit the page DOM, arbitrary
host functions, or page network privileges.

Blob worker source is captured at construction, so revocation after a valid
construction does not break the already-started worker; a revoked URL cannot
start another worker. Entry and module dependency sources are explicitly
authorized by the existing resolver. No new implicit HTTP transport.

## Binary data and pointer actions

Blob and File preserve immutable copied bytes, slicing, UTF-8 reading and
metadata. Local object URL registry uses secure random identifiers and is
snapshot-local. Revoking URLs releases their registry quota. Blob objects
are capped at 16 MiB/4096 parts, registry at 128 URLs/32 MiB; local GET/HEAD
fetches use the existing Response body limit. FileReader supports scheduled
text (UTF-8), ArrayBuffer and bounded data URL reads, event callbacks and abort;
pending callbacks remain in the guest heap. Physical local-file access,
streaming and arbitrary binary multipart upload are not supplied.

Pointer events retain genuine input fields and active/capture state.
`__stasisDispatchPointer(element,type,options)` is an explicit embedder action
for an identified connected element; subsequent moves and release are routed
to captured targets with got/lost capture events. Events are not falsely
marked trusted. The virtual screen reports actual guest viewport dimensions;
there is no physical monitor integration or compositor hit-testing.

## Software Canvas 2D

See [software canvas](software-canvas.md). RGBA pixels, active paths, drawing
state/clip/transforms and callbacks live in the heap. Actual bounded raster
and PNG encoding, native intrinsic dimensions, stable canvas context identity
and Blob callbacks are tested. The engine does not pretend to support WebGL,
hardware rendering, decoded external images, worker-transferred OffscreenCanvas
or exact system font shaping.

## Real deployed workloads

- [MDN dedicated Worker example](https://mdn.github.io/dom-examples/web-workers/simple-web-worker/):
  actual page input handlers send multiplication to real worker code. After
  first result 6, freeze with product 42 still queued, restore in a different
  OS process, receive 42 and send a new interaction receiving 72. No worker
  script reload. Run `node bench/realworld/mdn-worker.mjs freeze` then
  `node bench/realworld/mdn-worker.mjs restore`.
- [Breakout game](https://breakout.enclavegames.com/lesson10.html):
  actual 480×320 drawing, ball, paddle, lives, scores and key events. Freeze
  while the right key is held, assert identical full bitmap hash and state
  after fresh-process restore, advance animation, then change direction with
  left-arrow input. Run `node bench/realworld/canvas-breakout.mjs freeze` then
  `node bench/realworld/canvas-breakout.mjs restore`.
- [Excalidraw](https://excalidraw.com/) now mounts its actual two canvases and
  renders rectangles from its real toolbar and pointer actions. The SVG path
  tokenizer depends on Annex B RegExp capture properties, now backed by actual
  native matches. A fresh public capture passed: scene 0→1, painted bitmap hash
  1096359365→555077142; cold restore retained the exact hash and scene; another
  rectangle changed the scene to 2 and pixel hash to 3503183637 without rendering
  tick errors. This is a **drawing/resumption feature pass**, not whole-site parity:
  IndexedDB library storage is now available in the snapshot-local implementation; general drawing/text/image tools
  are not comprehensively verified.
- [Svelte playground](https://svelte.dev/playground/hello-world) advances
  beyond missing Worker to native module Worker source loading. Genuine SVG
  anchor identity resolves a subsequent route API error. Actual editor model now initializes and resumes edits; caret range geometry
  and compiled iframe preview remain unproven.
- Desmos advances beyond the prior WASM stack trap and missing entropy API,
  and now has bounded English Intl support. Heavy native layout during startup remains unproven.

Previous W3C tabs, React/Vue/Svelte TodoMVC and Calculator.net feature gates
remain in the public smoke suite. The deterministic framework tests still run
without live website dependencies. All public probes are anonymous, isolate
the guest, use explicitly approved HTTPS sources and keep downloaded site code
and heap images out of version control.

## Remaining gates

True parallel workers, broader worker-local I/O and host-managed external effects beyond Fetch/XHR, nested/shared/service workers, MessagePort
transfers, decoded media, richer font/layout/graphics parity, complex editor
resumption and host deadlines remain incomplete. A safe release should keep
Hollow's fallback for sites whose behavior has not passed. A snapshot
encoding or boot-only result is not an application-resumption pass.
