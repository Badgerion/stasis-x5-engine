# Stasis X5 Engine

Freeze a running JavaScript runtime. Revive it in another process.

Stasis X5 is a portable runtime engine built toward one goal: cheaply serialize
a fully functioning browser runtime, so a million suspended browsers can sit
in storage consuming no active compute, and only the ones that need to act
wake up.

The mechanism: QuickJS compiled to WebAssembly, where the entire engine heap
lives in WASM linear memory. A snapshot is that linear memory, compressed,
with a versioned header. Restore is a fresh WASM instance, deterministic
host-function re-registration, host table hash verification, then overwriting
linear memory with the snapshot image. Closures, event listeners, framework
state, guest DOM, timers, and pending promises survive because they are all
guest heap objects.


## Rust host (primary)

The host engine is Rust (`crates/stasis-x5-engine`, library plus `stasis-x5`
CLI), driving QuickJS compiled to WebAssembly through wasmtime. The guest
is our own build: vendored QuickJS (`guest/quickjs`, MIT) plus a small shim
(`guest/shim.c`) exporting named functions and importing exactly two host
primitives. `assets/guest.wasm` is prebuilt and embedded, so `cargo build`
needs no WASI SDK; `guest/build.sh` rebuilds it. The guest DOM bootstrap
(`assets/guest.js`) stays JavaScript inside QuickJS, which is the correct
layer: it must live in snapshotable memory.

Architecture decision: rquickjs native was rejected because native QuickJS
heap objects live in host process memory with host pointers, so there is
no linear memory image to serialize; the snapshot mechanism requires the
guest heap inside WASM linear memory. Driving the old Emscripten module
through wasmtime was rejected because its imports and exports are minified
and its runtime glue is JavaScript, an undocumented ABI. Wasmtime plus our
own guest build preserves the mechanism with named exports.

Snapshot compatibility: the v2 container format is shared and the Rust host
decodes and materializes JavaScript-host v1/v2 snapshots. The memory image
inside belongs to one guest binary, so Rust snapshots stamp
`engineAbi: guest-wasm-quickjs-2` and host table version 2. The snapshot
also pins the exact native guest WASM and bootstrap hash. Restore of an older raw heap or legacy Emscripten image is refused
with `engine-abi-mismatch`;
a different guest build with the same ABI name is refused with
`guest-image-mismatch`. The container remains decodable for inspection.
Recreate tabs from their source/checkpoints when upgrading from native ABI 1;
heap migration is not performed.

```rust
use stasis_x5_engine::*;
let host = host_table(vec![]);
let base = create_base_image(host.clone(), system_clock())?;   // store once
let mut tab = fork_engine(&base, host.clone(), system_clock())?;
tab.eval("document.body.innerHTML='<button id=b>Go</button>'; globalThis.n=0; document.getElementById('b').onclick=()=>n++")?;
let diff = tab.snapshot();                                     // dirty-page diff
let mut revived = restore_engine(&[&diff], Some(&base), host, system_clock())?;
revived.eval("document.getElementById('b').click(); n")?;      // 1
```

CLI: `stasis-x5 eval|base|snapshot|restore|fork|restore-diff|info`.
Compiled guest module is disk-cached under `~/.cache/stasis-x5`
(`STASIS_X5_CACHE_DIR` overrides), so repeat CLI runs start in about 20 ms
instead of about 1 s of cranelift compilation. This directory contains
trusted native executable artifacts, not untrusted tenant snapshots. Keep
it private to the embedding service, never accept uploaded `.cwasm` files,
and set `STASIS_X5_DISABLE_CACHE=1` if no trusted cache location is available.
New entries are published atomically to avoid readers mapping a partial
artifact during simultaneous starts.

Measured Rust vs JavaScript host, same machine, median:
small tab diff 8.6 KiB (JS 10.0 KiB), freeze 5.1 ms (JS about 7.8 to 10 ms),
cold restore plus click 13.3 ms (JS cold restore 37.7 ms), pooled restore
2.5 ms (JS 3.8 to 7.9 ms), base image 262 KiB (JS 249 KiB), million-tab
projection 8.0 GiB (JS 9.5 GiB). Release binary 11 MB, guest wasm 1.0 MB,
per-instance linear memory 16 MiB. `cargo run --release --example bench`
reproduces. Rust tests: `cargo test --release`, 10 tests including 100
cycles, Preact onClick, pool tenant isolation, cross-process CLI restore,
and the JavaScript snapshot interop fixture.

Native JavaScript compatibility now includes actual QuickJS ESM loading
and a snapshotable asynchronous network request/response bridge. A trusted
host resolver supplies module source, while an explicit network policy and
host queue handle `fetch` and asynchronous `XMLHttpRequest`. The engine does
not open sockets itself or silently re-dispatch leased requests after restore.
See [JavaScript compatibility](docs/javascript-compatibility.md) for the API,
real Preact/restore fixture, security boundary, and remaining gaps.

Generic host functions still take and return JSON values only (no arbitrary
async host objects or callbacks into guest). The network bridge uses durable
guest promises with explicit host completions instead of such callbacks.
The pool has no idle eviction or aggregate memory cap yet; grown instances
are not reused as smaller instances. `eval` returns JSON-shaped values
with undefined mapped to null.

The package host (`src/wasm-engine.js`) now drives the same guest WASM and
bootstrap as Rust. The historical Emscripten implementation (`src/engine.js`)
remains only as a reference. See the WASM package section below. Native ESM and the async network bridge
are available from both hosts; a tested Node → Rust → Node transfer preserves
module bindings, a pending request, DOM and event listeners.

## Release-blocker stabilization

The engine now includes bounded QuickJS/WASM execution, trap-safe pool
disposal, native framework-compatible DOM APIs and classic-script filenames,
OS-backed Web Crypto randomness, and snapshotable Performance timing.
Actual React, Vue and Svelte production bundles are regression-tested through
fresh-process restoration with pending network and live geometry.

See [release readiness](docs/release-readiness.md), [runtime safety](docs/runtime-safety.md)
and [browser compatibility](docs/browser-compatibility.md). Run
`npm run test:frameworks` for deterministic framework restoration and
`npm run bench:realworld -- w3 todo todo-vue todo-svelte calc` for the
opt-in public-site smoke suite. Complex editor/canvas sites and hard host
resource deadlines are still incomplete; this is not full browser parity.

## Dedicated Workers and software Canvas 2D

The engine now includes true isolated native worker realms in its snapshotable
heap, bounded structured clone and ArrayBuffer transfers, Blob/object URLs,
actual software Canvas 2D and PNG output, and stateful pointer capture.
See [worker and canvas readiness](docs/worker-canvas-readiness.md) for public
fresh-process proof and deliberately unsupported browser features.
Workers are cooperative, not parallel; no external graphics runtime is added.

## Storage and worker networking

Snapshot-owned transactional IndexedDB and policy-bound worker Fetch/XHR now
join the existing guest APIs. Real MDN notes and worker applications, plus
Svelte editor-model resumption, exercise the actual application code.
See [storage/editor readiness](docs/storage-editor-readiness.md).

## Bounded internationalization

The guest also includes deterministic, snapshotable English Intl (en-US/en-GB)
with installed number/date/list/plural patterns, locale normalization, and
bounded segmentation. It is not full multilingual or timezone parity.
See [Intl compatibility](docs/intl-compatibility.md).

## Architecture (reference JavaScript host)

- **Engine (`src/engine.js`)**: guest runtime lifecycle. `createEngine`,
  `createBaseImage`, `eval`, `tick`, `snapshot`, `snapshotFull`,
  `snapshotIncremental`, `compactChain`, `dirtyPages`, `restore`, `dispose`.
- **Guest bootstrap (`src/guest.js`)**: everything that must live inside
  snapshotable memory. Guest DOM v1 and a guest timer queue driven by an
  injected host clock. The host supplies exactly one primitive here,
  `__stasisNow()`.
- **Snapshot format v2 (`src/format.js`, decodes v1)**: magic, JSON header,
  brotli payload. Kinds: `full`, `base` (shared bootstrap image),
  `pagediff` (dirty-page XOR against a base), and v1 `incremental`. Header
  carries format version, host table version and hash, memory size, base
  identity and bootstrap version, page size, dirty page count, chain depth,
  and sha256 checksums.
- **Shared base image**: the bootstrapped engine, guest DOM included, is
  frozen once as a base. Tabs fork from it and each tab snapshot is only a
  dirty-page diff against the base, so the DOM cost is paid once per base,
  not once per tab. One materialized base image plus page-hash index is
  cached per distinct base in a process (cap 4) and shared by its tabs.
- **Instance pooling (`createPool`)**: pre-instantiated QuickJS instances
  with host dispatchers registered and the base image loaded. Checkout
  rebinds host closures to the checking-out tenant and overwrites the full
  linear memory with the target image before any guest eval, unless the
  instance is pristine with that exact base loaded, in which case a fork
  needs no overwrite and a single diff applies in place. Instances are
  segregated into buckets by host table hash, base id, and memory size;
  exhaustion falls back to a cold ephemeral instance, never to a
  mismatched bucket and never blocks. `engine.dispose()` on a pooled
  engine is checkin. Pool size, memory cap, and idle timeout bound cost,
  and `pool.stats()` reports hits, misses, fallbacks, checkout and
  restore latency. A default pool can be set with `setDefaultPool`, and
  `pool: false` forces cold on any call.
- **Dirty-page tracking**: page-hash and memcmp scan at freeze time, 4 KiB
  pages. WASM linear memory gives the host no write barrier, and guest
  allocator hooks would miss writes through existing references, so the
  scan is the honest mechanism: native memcmp per page against the retained
  base image, hash only dirty pages, XOR and brotli only dirty pages.
  Freeze stops paying full-memory compression for small tabs.
- **Host shell (yours)**: network, cookies, files, rendering, capability
  policy. Host functions are not in the snapshot. The guest heap stores
  host-ref ids, so registration order is part of the format: the table is
  sorted by name, internal primitives first, hashed into the header, and
  restore with a different table is refused with a named error rather than
  silently binding ids to the wrong functions.
- **Browser layer (future)**: a browser built on Stasis X5 keeps perceive and
  act outside, checkpoint becomes snapshot plus interaction journal, and
  selective replay becomes the reconciliation layer for an external world
  that does not freeze. Not built yet.

## API

```js
import { createBaseImage, createEngine, restoreEngine, compactChain, createPool } from 'stasis-x5-engine';

const host = { ping: (s) => 'pong:' + s };
const base = await createBaseImage({ host });        // store once, share
const tab = await createEngine({ host, base });      // fork, no bootstrap eval
tab.eval('document.body.innerHTML = "<button id=b>Go</button>"');
tab.eval('globalThis.n = 0; document.getElementById("b").addEventListener("click", () => n++)');
const diff = tab.snapshot();                         // dirty-page diff vs base
tab.dispose();

const revived = await restoreEngine(diff, { host, base }); // or [base, diff]
revived.eval('document.getElementById("b").click(); n');   // 1
revived.snapshot();                                  // still diffs vs base

const full = revived.snapshotFull();                 // standalone image
const inc = revived.snapshotIncremental([base, diff]); // chained pagediff
const compacted = compactChain([base, diff, inc], { host }); // one diff vs base
tab.dirtyPages();                                    // { dirtyCount, totalPages, against }

// Pooled: warm instances, checkout overwrite is the isolation boundary.
const pool = createPool({ size: 4, host, base, idleTimeoutMs: 60000 });
await pool.warmup();
const pooledTab = await pool.fork();                 // pristine: no overwrite
const pooledRevived = await pool.restore(diff);      // diff in place or overwrite
pooledTab.dispose();                                 // checkin, not destruction
pool.stats();                                        // hits, fallbacks, checkout/restore ms
pool.dispose();
```

A tab diff that dirties over 25 percent of pages, or whose payload exceeds
60 percent of the base artifact, rebases instead: `snapshot()` stores a
fresh full image with `rebasedFrom` in the header and the tab leaves the
base. Past that point the diff no longer pays. `{ rebase: false }` forces a
diff, `{ full: true }` forces a full image. A diff restored against the
wrong base, a base from another bootstrap version, or no base is refused
with a named error. Engines created without a base snapshot full images,
as before.

Host functions cross the boundary with primitive arguments and returns
(string, number, boolean, null, undefined). Object returns cross as JSON.
Guest errors throw with the guest error name and message.

### Optional process-supervised Node host

`createHostSessionManager({ maxActiveSessions, deadlineMs, startupDeadlineMs })`
runs each admitted session in a dedicated Node child process. Its async
operations use external wall-clock supervision; a timed-out process is
terminated and never reused, and a prior snapshot can be restored in a
fresh child. Unlike a retained instance pool, admission covers starting,
running and terminating sessions. This is not an OS sandbox or an RSS
limit; the direct synchronous API is unchanged. See
[process-supervised Node sessions](docs/host-sessions.md) for callback
configuration, resource bounds, and deployment limitations.

## Guest DOM v1

Everything below lives inside snapshotable memory and survives freeze and
revive: form state, custom element state, shadow trees, storage, cookies.

| Area | Status |
|---|---|
| HTML parser | Raw-text script/style, RCDATA textarea/title, void elements, optional end-tag inference (p, li, dt/dd, tr, td/th, option, optgroup, table sections, head/body), implied tbody, named and numeric entities, comments as nodes, doctype skipped, duplicate attributes first-wins, misnested end tags pop to match. No adoption-agency reconstruction, foreign content parses as generic elements. |
| Selectors | Tag, universal, id, class, attribute (all operators, i flag), descendant, child, adjacent and general sibling combinators, comma groups, :first/last/nth-child, of-type variants, :only-child, :empty, :root, :checked, :disabled, :enabled, :required, :not, :is, :where, :has basics, matches, closest. |
| Forms | Input value/checked/disabled with dirty tracking, radio groups, select/option selected and selectedIndex, textarea, form.elements, submit and reset events, requestSubmit, constraint validation (required, email, url, number range, pattern, length, custom validity), FormData construction from form. No navigation on submit: submission is recorded, the host shell decides what it means. |
| Custom elements | customElements.define/get/whenDefined/upgrade, constructor on parse and createElement, connected/disconnected/attributeChanged callbacks, observedAttributes. Late define upgrades prototype and fires callbacks; the constructor is not re-run on late upgrade. |
| Shadow DOM | attachShadow open and closed, query isolation, slot assignedNodes/assignedElements with flatten, event retargeting, composed vs non-composed propagation. Shadow trees are not cloned by cloneNode. |
| Events | Event handler IDL properties (onclick, oninput, onsubmit, onkeydown, and the standard on* set) exist on the node prototype, setting registers a listener, null removes, handler functions survive snapshot/restore. Capture, target, and bubble phases, once, passive flag, stopPropagation, stopImmediatePropagation, preventDefault, Event and CustomEvent with detail, composedPath, focus/blur/focusin/focusout with activeElement, click activation behaviour for checkbox, radio, submit, and reset. |
| DOM APIs | cloneNode deep, insertAdjacentHTML/Element/Text, outerHTML, dataset, inline style with cssText and setProperty, append/prepend/before/after/replaceWith/remove, getElementsByTagName/ClassName. |
| Computed style and geometry | Native CSS cascade and geometry. Mutations invalidate layout; the first dirty geometry/style read synchronously transfers the live structured DOM and recomputes native layout in place. Clean reads reuse cached boxes. Both Rust and Node use the same native engine. |
| Layout observers | Geometry-based ResizeObserver and IntersectionObserver with checkpointed subscriptions, previous samples, scroll/viewport invalidation and coalesced guest callbacks. |
| MutationObserver | childList, attributes with filter and old value, characterData, subtree, microtask delivery, takeRecords, disconnect. Pending records and observers are guest heap state and survive restore. |
| TreeWalker / NodeIterator | whatToShow bitmask, filter function or object, accept/reject/skip, next/previous, parent, child, sibling navigation. |
| Range / Selection | setStart/setEnd/selectNode/selectNodeContents/collapse, commonAncestorContainer, toString, clone/extract/delete contents for whole-child ranges and single text slices. Cross-parent partial extraction throws as a documented gap. |
| Document | readyState lifecycle through open/write/close with DOMContentLoaded then load on a guest timer, title, forms/images/links/scripts collections, cookie jar with expiry and max-age, localStorage and sessionStorage guest-side. |
| Platform basics | URL and URLSearchParams subset, navigator, location and history stubs, matchMedia stub, requestAnimationFrame on the guest timer queue, queueMicrotask, btoa/atob. |

Timers: `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval` on a
guest queue. The host injects the clock and calls `engine.tick()` to fire
due timers. Each tick processes the timer/animation-frame callbacks that
were already due at the start (in due-time then registration order), up
to the existing task guard; callbacks queued during a tick run on a
later tick, and an overdue interval fires at most once per checkpoint.
Pending timers and promises survive snapshot and restore. Promise jobs
are drained at the outer guest evaluation checkpoint; this is not a
browser compositor or a real-time wall-clock guarantee.

## Host parse transfer (native)

The Rust host parses HTML with Stasis's own native engine
(`crates/stasis-x5-engine/src/native/`): an arena-backed DOM with
`NodeId` intrusive links and interned names, an HTML parser progressing
toward the WHATWG rules (tokenizer with data, RCDATA, raw text, script
data, comments, doctypes, CDATA in foreign content; tree building with
implied html/head/body, optional end tags, active formatting
reconstruction, adoption-agency repair, table foster parenting,
templates, SVG/MathML foreign content), and a CSS engine subset
(stylesheet parsing, selectors with combinators, attribute operators
and structural/logical pseudo-classes, cascade with specificity and
importance, inheritance, custom properties with `var()`).

The parsed tree serializes once and guest DOM nodes are built from it
via `__stasisLoadTransfer`. The guest stays authoritative for
mutation, listeners, and snapshots, so the snapshot format is
unchanged. `parse_html_transfer(html, with_styles)` returns the
transfer tree, `load_transfer_js` gives the guest bootstrap call.
Computed styles for a core property set transfer with each element and
surface through `getComputedStyle`. Feature `host-parse`, on by
default, no third-party parser dependency.

Closed Dec 30, 2026: frameset documents (frameset replaces empty
body, nested framesets, frame, noframes, after-frameset content
dropped), select insertion mode (option/optgroup/hr/script/template
only, input/textarea/table pop the select, nested select ends it),
the full 2,231-entry named character reference table with
longest-prefix and attribute legacy rules, external stylesheets via
host resolver only (`parse_html_transfer_with`, link rel=stylesheet
interleaved with style elements, @import expansion depth/cycle
bounded, core never fetches), proper guest template content fragment
(transfer, innerHTML, clone, snapshot/restore), and a 90+ property
computed core set with border/inset/overflow/flex/gap shorthand
expansion.

Layout is native too (`native/layout.rs`): block stacking with sibling,
parent-child, and empty-block margin collapsing (negative margins,
BFC containment) and auto-margin centering, inline formatting with
line breaking, text alignment, direction rtl, and float intrusion,
flex row/column with wrap, grow/shrink, gap, justify and align, grid
tracks (px/%/fr/auto/minmax/repeat) with named areas, explicit and
negative lines, named lines, subgrid track inheritance, spans,
auto-placement (sparse and dense), implicit tracks, and rowspan
height distribution, tables with column sizing, colspan, rowspan
occupancy and height distribution, captions and border collapse,
multi-column layout (column-count/width, balancing, column-fill auto,
column-span all, break-before column, inline runs splitting across
columns at line granularity with orphans/widows, column-rule geometry
recorded on the container and transferred as `columnRules`), vertical
writing modes (vertical-rl/lr and sideways column stacking via axis
transposition, text-orientation upright/mixed/sideways advances, nested
horizontal-tb subtrees keeping physical orientation), full transform
lists as one 4x4 matrix about transform-origin: 2D functions plus
translate3d/z, scale3d/z, rotateX/Y/Z, rotate3d axis-angle,
perspective() and parent perspective/perspective-origin with real
projective divide, matrix3d, backface-visibility, preserve-3d
composition for direct transformed descendants, AABB rect geometry
and the effective matrix transferred as `transform3d`,
absolute/fixed/relative positioning, floats with clear, overflow
scroll extents, replaced elements with intrinsic sizes and
aspect-ratio, framesets, min/max clamping, box-sizing, percentage and
vw/vh/calc lengths. Text measurement uses authored embedded metric
tables (`native/font.rs`, no font files read or copied): per-glyph
advances for sans/serif/mono classes, kerning pairs, weight widening,
script fallbacks (CJK full-width, combining marks zero), text shaping
(Latin ligatures, Arabic joining forms and lam-alef, Indic conjuncts,
emoji ZWJ sequences and flag pairs as single clusters), a UAX #9
bidirectional implementation (explicit embeddings/overrides/isolates,
weak and neutral resolution, implicit levels, visual ordering of
inline items), and vertical metrics driving line-height normal and
ch/ex/cap/ic units, so
geometry is reproducible across machines. Geometry transfers with the
tree (`parse_html_transfer_options` takes a viewport, default
1024x768) and surfaces in the guest as `getBoundingClientRect`,
`getClientRects`, `offset*`, `client*`, `scroll*`, `innerWidth` and
`innerHeight`, surviving snapshot/restore in guest heap. Guest
mutations invalidate layout; geometry and computed-style reads
automatically flush native layout, while clean reads reuse cached boxes.
Relayout transfers the structured live DOM (not serialized HTML) to the
native arena and applies results back to existing guest nodes, so
identity, listeners and closures survive. The default provider has no
implicit I/O. An explicitly configured resolver may supply stylesheets.
The conservative dirty-layout fallback recomputes the full native
document, not an incremental dependency graph.
See [live layout](docs/live-layout.md).
Shadow DOM relayouts too: guest shadow
trees use dedicated structured fragment fields, and native layout expands slots
(assigned nodes, named slots, fallback) and scopes shadow styles
(document rules do not reach in; `:host`, `:host-context`, and
`::slotted` do), and geometry applies back onto the existing shadow
nodes. Declarative shadow DOM parses natively on the host and in
guest `innerHTML`; `assignedSlot` and `getHTML({serializableShadowRoots})`
are supported. External stylesheets on the guest relayout path resolve
from a guest-supplied map
(`__stasisRelayout({stylesheets: {href: css}})`) or a host resolver
registered with `relayout_host_entry_with_resolver`. CSS nesting
(`&`, implicit descendant, nested @media/@layer/@scope), @scope with
limits, cascade @layer ordering (important reverses), @property
registration (initial value, inherits), `:nth-child(of ...)`, and UA
hints for closed details/dialog/popover, `input[type=hidden]`, and
`dir` are implemented; dialog/popover/details guest APIs
(show/showModal/close, showPopover/hidePopover/togglePopover, open,
toggle events) are present. Subgrid auto parent rows are sized from
subgrid item contributions per track and relaid out against final
parent tracks.

Scripts execute after transfer through the integrated API:
`load_and_run_js_with_url(tree, resolver, document_url)` loads the tree
and runs classic scripts in document order, then defer and module scripts,
then async scripts (deterministic rather than browser-exact scheduling).
Classic scripts run in global scope with `document.currentScript`; module
scripts are compiled and evaluated using QuickJS's native module loader,
with native graph, live binding, namespace cache, dynamic import, and
top-level await semantics, and typed JSON import default exports. The host supplies normalized URL-based module
sources explicitly; there is no implicit filesystem or network lookup.
Pending top-level await remains pending in `__stasisScriptResults` until
its jobs settle, including across a snapshot/restore. Inline/external
module identity and import-map resolution are supported; unsupported types
are reported skipped. The full DOM is present for every script because
transfer happens after parsing, unlike parser-inserted execution
mid-document. See [JavaScript compatibility](docs/javascript-compatibility.md).

Native gaps, exact: HTML is a progressing subset, not full WHATWG
conformance (adoption agency and insertion modes cover common paths
plus probed edges; not every spec edge). CSS covers the expanded core
cascade; property coverage beyond the core set is pass-through, and
@container queries, :scope root resolution inside @scope (matches
html/shadow host only), and animation/transition interpolation are
not modeled. Layout is deterministic but not browser-exact: metric
tables are authored approximations of generic families, not any real
font; shaping covers ligatures, Arabic joining, Indic conjuncts, and
emoji clusters but not full OpenType feature sets, complex-script
reordering beyond bidi, or glyph-level positioning. Multicol block
segments do not split mid-block. Writing modes transpose at the
outermost vertical container; nested vertical inside a horizontal
island inside vertical is approximate. Transforms project corners of
the border box; preserve-3d composition is exact for direct
transformed descendants, deeper chains flatten approximately, and
transform-origin z is honored but perspective-origin uses the parent
border box. Relayout matches geometry by element-child path and tag
(shadow trees included); a guest mutation that changes tree shape
between serialize and apply reports mismatches instead of guessing.

## Measured

One x86_64 Linux machine, Node v24, `npm run bench` and
`npm run bench:pagesize`. Million-tab figures are projections from measured
per-tab stored bytes, not a million-tab run. The shared base is stored once,
so per-tab storage is the diff.

| State | Stored per tab | Freeze | Restore base+diff | 1M tabs projected |
|---|---|---|---|---|
| Shared base image (once) | 249 KiB | about 350 ms create | cold fork about 34 ms | shared |
| Small tab forked from base | 10.0 KiB diff, 66 of 4096 pages dirty | about 10 ms | cold about 25 to 38 ms | 9.5 GiB |
| 5 MiB page-like guest state | 2.0 MiB forced diff, 2112 pages dirty | about 370 ms | cold about 84 to 89 ms | 1.9 TiB, rebases by default |

Comparison: before shared base, a small tab stored a 250 KiB full snapshot
(239 GiB per million projected) and freeze paid full-memory brotli at about
140 to 168 ms. Now the small tab stores a 10.0 KiB diff and freeze is
about 10 ms, of which the dirty scan is about 4 ms. Cold restore was
about 220 ms when every restore re-decompressed the 16 MiB base artifact
just to read its header; header-only decode plus the cached base image
brought cold small-tab restore to about 25 to 38 ms median.

Pooling (`npm run bench:pool`, warm process, median of 15 to 20 runs):
small-tab restore cold 37.7 ms median, pooled 3.8 to 7.9 ms across pool
sizes 1, 4, and 16; fork cold 27.3 ms, pooled about 3 ms, pristine fork
0.4 ms. 5 MiB tab restore cold 83.6 ms, pooled about 51 ms: there the
diff payload itself dominates, pooling cannot remove it. Checkout itself
is 0.02 to 0.03 ms median. Warmup costs about 16 ms for pool 1, 65 to
75 ms for pool 4, 270 to 440 ms for pool 16. Each pooled instance holds
exactly 16 MiB of linear memory plus WASM and host overhead; process RSS
delta per instance was too noisy to report as a per-instance figure, so
the pool caps by count and by `maxMemoryBytes` against linear memory.
Pooling helps a warm process or fleet. A single cold serverless
invocation still pays warmup, so pooling is not a cold-start fix.

Page size sweep (`bench:pagesize`): with XOR payloads, stored bytes are
nearly page-size insensitive, small tab 8.7 KiB at 1 KiB pages to 8.9 KiB at
64 KiB pages, because unchanged bytes inside a dirty page XOR to zero and
compress away. Page size sets freeze CPU through raw XOR input size:
103 KiB at 1 KiB pages, 260 KiB at 4 KiB, 768 KiB at 64 KiB for the small
tab. `PAGE_SIZE` is 4096, near the byte minimum with a quarter of the index
entries of 1 KiB pages.

Large state honesty: a 5 MiB tab dirties over half of all pages, its forced
diff is about the size of a full snapshot, and default `snapshot()`
rebases to a full image. Shared base economics apply to the many small
tabs, not to tabs carrying megabytes of unique state. Those pay for their
state either way.

Earlier experiment results (100/100 destroy/restore cycles, Preact state,
429-byte raw incremental diff, argv and host-order hazards) are in
`REPORT.md`, scripts in `examples/`.

## Security posture

Restore is code execution. A snapshot can contain authentication tokens,
personal data, and half-completed forms that never appear in serialized
HTML. Format v2 carries sha256 checksums, which detect corruption; they do
not authenticate against an attacker and they do not encrypt. The production
envelope must be authenticated encryption with per-profile keys, isolation,
expiry, and real deletion, wrapping this format. Key management is out of
scope for phase 1 and is not faked here. Corrupted snapshots and host table
mismatches are refused with named errors today.

Pooled reuse isolation: checkout overwrites the full linear memory and
rebinds host closures before any guest eval, checkin drops tenant closure
references, and buckets segregate host tables and bases. A secret set by
one tenant is tested absent for the next tenant on the same instance.
Pristine instances that have never served a tenant are the only ones that
skip overwrite, and only for their exact base.

Freezing the runtime does not freeze the internet. A seat held before
snapshot may be released while suspended. Reconciliation on resume is a
separate layer and remains required.

## Status and roadmap

Engine core, guest DOM v1, shared base images, dirty-page tracking, and
instance pooling are built and tested: API, format v2 with v1 decode, base
plus diff restore, rebase and compaction, guest timers, host table
verification, cross-process restore, pooled reuse with tenant isolation,
and the DOM surface in the table above. `npm test` runs 37 tests,
including 100 snapshot/restore cycles, 100 base+diff cycles, 100 pooled
cycles, Preact state across restore, and per-area DOM tests with restore
checks.

Unproven, in order:

1. Real site bundles. QuickJS performance and compatibility on production
   bundles is untested.
2. ARM restore. Theory is favorable, wasm32 memory image is little-endian
   with offset pointers, but no ARM machine has run it. No portability claim
   until tested.
3. Layout fidelity. Native deterministic layout ships with authored metric tables, multicol, writing modes, grid areas/subgrid, and full transforms; browser-exact shaping and remaining spec edges are unproven.
4. Authenticated encryption envelope with key management, expiry, deletion.
5. Browser integration: snapshot plus journal as checkpoint, replay as
   reconciliation.

Apache 2.0.

## WASM npm package (Node / Vercel)

The package root is the publishable WASM package: a JS host
(`src/wasm-engine.js`) driving our own QuickJS guest
(`assets/guest.wasm`) through the platform WebAssembly API. No native
binary, no external QuickJS dependency, no browser process. It runs
in Node and in Vercel serverless functions. The package bundles layout.wasm,
compiled from the same Rust HTML/CSS/layout code without Wasmtime imports.
It loads native documents and updates geometry synchronously after mutations
without an external layout service.

```js
import { createEngine, restoreEngine, createBaseImage } from 'stasis-x5-engine';

const engine = await createEngine({ host: { double: (n) => n * 2 } });
engine.eval('globalThis.c = 41');
const snapshot = engine.snapshot();          // Buffer, shared v2 container
const revived = await restoreEngine(snapshot, { host: { double: (n) => n * 2 } });
revived.eval('c');                            // 41, closures and DOM intact
```

Until the package is published to npm, consumers install from git,
pinned to a commit:

```json
"stasis-x5-engine": "github:Badgerion/stasis-x5-engine#<commit>"
```

### How patches reach consumers

1. Patch lands in this repo. CI (`docs/ci-templates/ci.yml`, move to `.github/workflows/` to enable) runs the
   WASM package tests, the full JS suite, `npm pack --dry-run`, and
   the Rust suite on every push, so a broken package cannot merge
   quietly.
2. Git-pinned consumers (Hollow today) update by bumping the pinned
   commit in their `package.json` and reinstalling. Nothing updates
   silently; the pin is the version.
3. npm consumers update on release: bump `version` in `package.json`
   (and the Rust crate version together), push tag `v<version>`, and
   `docs/ci-templates/publish.yml` tests then publishes with
   provenance. Ordinary patches never publish on their own.
4. Native layout source changes must rebuild assets/layout.wasm using
   guest/build-layout.sh (Rust wasm32-unknown-unknown target). Changes (`guest/shim.c`, vendored QuickJS, `assets/guest.js`)
   must rebuild `assets/guest.wasm` (`guest/build.sh`, needs wasi-sdk)
   in the same commit. A guest binary change is a snapshot ABI change:
   bump `ENGINE_ABI` in `src/wasm-engine.js` and the Rust host, and
   expect old snapshots to be refused rather than mis-restored.
