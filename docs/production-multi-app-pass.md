# Multi-application compatibility and hardening candidate

This candidate continues the finite [production checklist](production-checklist.md).
The following proofs were obtained on the individual implementation branches
before integration; the final combined guest and host must pass the regression
suite before release. Hollow remains unchanged.

## Confirmed feature proofs

| Gate | Observed behavior in development |
|---|---|
| Sandpack actual upstream worker | Real 2,567,270-byte Babel worker and 3,587-byte runtime transformed TypeScript; pending compile survived process restore and produced subsequent results. |
| Sandpack actual upstream full bundler | Exact anonymous public dependency-tree and package response captures, real Babel/React-refresh assets, real compiler stages and rendered heading/button. A 25,475,320-byte snapshot retained the original iframe proxy and button; queued click 1→2 and new click 2→3 in fresh process. Real self-accepting HMR compilation produced a new heading/button and a new counter 0→1. No new host capture or upstream/frame error after restore. See [inline frames](inline-frames.md). |
| React selective hydration | Original deployed Next/React docs, actual nested Sandpack control, then genuine iframe assignment from its own code. With a cooperative host clock the article advanced from 12 to zero dehydrated Suspense boundaries, all six previews got React fibers, five original source assignments and the genuine initialized message. Exact original SSR iframe retained. Fresh-process restore of the 16,763,526-byte snapshot retained frame/proxy/original button identities and processed the actual queued parent compile to the upstream start reply, with no fresh capture, modules, logs or rejections. This is parent startup/protocol proof, not a full React-docs-specific preview compilation claim. |
| JSON Editor Online | Real four Astro islands, both editors, actual Tree switch and boolean control edit. Fresh process retained exact original editor and DOM, second user-style Boolean toggle changed model again without further module/network or unexpected errors. See [JSON editor readiness](json-editor-online-readiness.md). |
| JS Paint software line | All 53 real scripts completed, actual warning dismissal and Line toolbar, two pointer-drawn segments with 0→37→74 black pixels on original 683×384 canvas and undo history 0→1→2. A 7,380,795-byte snapshot restored exact canvas and first pixel hash; no script/step/rejection errors. Default WebGL-dependent Pencil remains unproven. |
| Excalidraw | Full top-level window relationships no longer trigger the recursive toolbar update; the missing selector `:scope > [data-region-item]` was the root cause. Actual scene 0→1→2 and exact painted-pixel hash at restoration, zero errors, independently verified. |
| Dillinger layout | Actual Monaco theme expanded repeated computed map size exceeded 57 MB; compact shared styles reduced same heavy live request to about 2.8 MB and one real layout from ~38.9s to ~1.9s under concurrent load. First genuine editor→sanitized-preview→save snapshot, and restored exact editor/DOM/model with second sanitized edit verified before a separate worker queue-count error during later pumps. New bounded pressure scheduling under test; do not label full editor gate passed until strict assertions succeed. |

## Additional engine changes

* Real scoped selector matching, Window realm identity, typed ResizeObserver
  entries/sizes and native-relative element scrolling.
* Media element DOM identity/control reflection (explicitly **no** media
  decoder/network access), base URI candidate caching, CSS inline priority,
  page-local bounded BroadcastChannel, and native UnicodeSets literal
  punctuation handling.
* Explicit per-session outer Wasm memory maximum in Node and Rust, immutable
  host-owned memory type and Wasmtime store limiter. Declared snapshot image
  over policy refused before decompression; no cap change needed to admit
  existing sites. Separate bounded warm-cache capacity, host JSON bridge
  and snapshot format bounds. See [runtime safety](runtime-safety.md).
* Native frame-owned workers and public captured GET response resources:
  exact URL, CORS, anonymous, bounded bytes/reads, no ambient transport,
  no implicit credentials or mutations. Frame navigation stays explicit.

Standalone feature results are not controlled performance benchmarks.
Real capture files and snapshots are not committed. Unsupported WebGL,
unproven complete Mermaid interactions and WebGL/Pencil and the remaining checklist
are not hidden by the new scoped passes.
