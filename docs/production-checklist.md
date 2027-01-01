# Stasis production release checklist

This checklist tracks the finite release work agreed after PR #19. The goal
is the portable resumable runtime, not to label every website Chromium
compatible. Hollow integration is expressly deferred. A gate is complete
only with code, repeatable assertions, and (for public applications) a real
interaction, fresh-process restore, and further interaction. A new missing
API is an explicit follow-up, not a silent pass.

## Proven foundation

- [x] Real JavaScript modules, asynchronous network requests, framework
  state and pending promises across Node and Rust hosts.
- [x] Live layout, DOM and CSSOM, HTML/XML parsing, native worker realms,
  storage, messages and bounded nested Wasm; the earlier feature-level
  regression matrix and actual deployed Svelte compiler pass.
- [x] Explicit external frame and classic-worker source authorization,
  actual MDN channel and Monaco external worker/editor resumption, scoped
  Sandpack console interaction. See
  [the PR #19 report](production-external-frame-worker-pass.md).

## Remaining application gates

- [x] Dedicated workers owned by isolated external frames: native ownership,
  bounded queues/transfer, termination, source authorization, cold restore;
  actual Sandpack compile, rendered preview and subsequent edit.
- [x] React docs: genuine selective hydration of nested Suspense, original
  iframe initialization and real interactive gallery/Sandpack preview.
- [x] Dillinger: bounded native layout transport, actual Monaco keyboard
  editing, Markdown preview update, cold restore and additional edit.
- [x] Mermaid Live: standards-aware media interfaces and actual editor /
  diagram workflow; do not claim media decoding without a decoder.
- [x] JS Paint: window relationship and accurate drawing/geometry; preserve
  Excalidraw's strict painted-pixel regression.
- [x] Modern 2048: actual gameplay and rendering (explicit opt-in bounded WebGL2 path); distinguish
  legacy 2048 from current deployment.
- [x] OpenStreetMap: actual geographic graphical tile rendering and interaction,
  using independently licensed self-rendered coastline fixtures; exact native
  Leaflet cold identity, geographic pixels, and zoom change verified. Original
  tile-provider delivery remains explicitly denied/unavailable.
- [x] SQLite Fiddle: actual API/function table compatibility and durable
  database interaction, beyond the passing SQL.js GUI gate.
- [x] Vue examples and iframe REPL: real example interactions and resumption.
- [x] JSON Editor Online: actual Astro app hydration and edit.
- [x] Hacker News Algolia: bounded actual search and continued operation.
- [x] Timeanddate stopwatch: actual Start/Stop and restored elapsed state.
- [x] Backbone TodoMVC: find a working official or verified deployment
  (the previous live page referenced missing assets), then test; report
  an upstream failure separately if no valid deployment is available.

## Verified PR #21 and #23 application gates

PR #21 verified the original deployed Sandpack compile and HMR, actual JSON
Editor Astro controls, HN search, JS Paint Line and Excalidraw pixels, and the
full deployed Svelte compiler across cold process restore. React selective
hydration and original iframe initialization passed; later original Next parent
initiated its real Sandpack gallery compilation and the same live button advanced
1→2→3 across a fresh process. Recovered bounded initial checkpoint errors are
recorded; the cold phase had no new capture or checkpoint error. JS Paint's default Pencil requires separately scoped
experimental WebGL support.

PR #23 exact runtime: 216 JavaScript and 134 Rust tests pass. Genuine cold
checks pass on Dillinger editor/preview, SQLite Fiddle (SUM 20 -> 42),
Timeanddate stopwatch, official Backbone distribution, actual Vue counter (0 ->
1 -> 2, preserving editor, iframe, proxy and button identity), and deployed
Svelte compiler/recompile. The Vue gate accepts only up to two explicit
optional es-module-shims capture denials (native import maps are used); no
other logs or unhandled rejections. The Svelte gate recovered one bounded
microtask checkpoint error per compile phase. These are feature-level proofs,
not clean browser parity or unrestricted host access.

The strict original Mermaid Live gate on the matching performance + opacity
runtime also passed: original keyboard edit generated real SVG graph-3,
30,101,533-byte snapshot, exact original editor/model/node and SVG/path
identities in the deployed preview after cold restoration, second edit
created graph-4 and actual new label elements, no logs/rejections or new
requests. See [strict Mermaid evidence](media-element-compatibility.md).

## Production engine hardening

- [x] Snapshot container bounds, exact guest/ABI/host policy checks, malformed
  page and chain rejection, tenant-isolated warm pools and capacity accounting
  (PR #20 merged, 169 JS and 119 Rust tests).
- [x] Explicit per-session resource admission and validated host deadlines;
  distinguish cooperative guest interruption from external process limits.
- [x] Bounded host bridges, isolation/negative tests and realistic load/snapshot
  measurements across multiple tenant sessions, including Node and Rust.
- [x] Expand tested real-site matrix and compare actual feature behavior with
  a conventional browser where available; rerun all prior proven gates.
The combined host work demonstrates 12 actual Vue sessions (24 base hits,
0 fallbacks), Node process slots until confirmed exit, actual process-kill
and independent native epoch deadlines, 16/64 MiB admitted memory limits,
and previous isolated snapshot/network/bridge rejection tests. It does not
claim hard process RSS, OS isolation or preemption of blocking trusted Rust
callbacks. Self-rendered OSM data is genuine geographic raster evidence,
not a replacement or workaround for the explicitly denied tile provider.

The prior-app regression matrix was refreshed on exact corrected seventh
runtime: 14/14 small-app feature gates, five actual Desmos/MDN gates, three
actual graphics gates and three compiler/source-gallery gates passed. The
conventional Chrome official Backbone behavior control was already verified
in the previous multi-session work. Actual Svelte and React compilation can
recover bounded initial microtask checkpoints; no claim of clean unrestricted
throughput. See [small apps](seventh-small-app-regression.md),
[MDN and Desmos](seventh-prior-regression.md), [graphics](sixth-graphics-regression.md),
and [compiler gates](seventh-compiler-regression.md). New changes that affect
existing capabilities still require corresponding regression gates.

A focused automation/CDP adapter for Puppeteer/Playwright is a separate
follow-up to this release checklist, not a prerequisite for the runtime
feature-level gates.

## Final modern game gate (explicit opt-in)

The original deployed modern 2048 application selected the genuine software
WebGL2 renderer, loaded its original raw font and eighteen SVG resources,
transferred its original canvas and painted a real visible 576×576 bitmap.
The actual ArrowLeft changed both persisted model and rendered pixels; a
9,016,697-byte full checkpoint preserved the same canvas identity, exact model
and bitmap in a fresh process. The original ArrowDown then changed both again
and the displayed score advanced to 4. The bounded native sampler-color
raster kernel retained exact JS differential pixels across 36 cases; unsupported
shader plans or active depth/stencil stay on the existing bounded JS path.
The deliberate third-party analytics denial remains explicit. See [actual
rendered game proof](software-shader-stage.md). This is a scoped opt-in
functional gate, not general WebGL2, display-rate performance or default
browser parity.

## Release decision

Keep the checklist honest when a public endpoint changes or a feature is
not supported. A partial feature proof does not satisfy the stronger app
gate. Each merged increment should record exact tested behavior, remaining
limitations, and test results. No claim of production-wide browser parity,
untrusted snapshot authentication or downstream integration is implied.
