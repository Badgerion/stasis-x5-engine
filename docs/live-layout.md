# Native live layout

Rust engines built with the default `host-parse` feature now flush the current
DOM synchronously on the first dirty geometry or computed-style read. No page
code needs to call `__stasisRelayout()` after setting a class, inline style,
text, or moving/inserting/removing a node. Clean reads use the cached boxes.
The guest sends typed DOM nodes (including shadow roots and template contents)
to the Rust arena instead of converting them to HTML and reparsing them. This
matters for live DOMs that cannot round-trip through an HTML parser (for example
programmatically inserted nodes in a table). Native layout results are applied
to the existing guest objects, preserving identity, listeners and closures.

The conservative invalidation unit is the whole document. Same-value
attribute assignments and detached-subtree changes do not schedule a
layout while required MutationObserver records are still delivered. The
cascade uses an index of mandatory subject selectors (ID, class, tag or
attribute); selectors without a mandatory simple key are always checked.
Complete selector matching, cascade ordering, shadow scope and inheritance
still run, so complex dependencies are not guessed. Flex/grid sizing,
inheritance and sibling selectors can depend on changes outside a local subtree;
recomputing affected subtrees alone without a dependency graph would be wrong.
No HTML reparsing is performed on this path, but this isn't incremental native
layout yet. Native CSS layout limitations still apply. Native initial computed
values are shared in the base guest image instead of repeatedly transferred per
element; the native CSS cascade supplies changed values.

## Host contract

The native bootstrap uses reserved host name `__stasisNativeLayout` with id
`-1` (without shifting embedders' user host IDs). The Rust provider has no
implicit network access. For custom viewport/stylesheet handling, register
`parse::relayout_host_entry_with_resolver`; it takes precedence. Already
resolved stylesheet text is retained inside the guest document and reused on
subsequent relayouts. Only the explicitly registered resolver may obtain new
external stylesheets. Legacy direct host calls passing HTML remain supported.

Arguments are `[tree, viewport, extras]`. The tree is
`{quirks, children}`, with node shapes `{kind:"element",name,namespace,
attributes:[[name,value]],children,template?:{children},shadow?:{children},
shadowMode}`, `{kind:"text"|"comment",text}`, and `{kind:"doctype",name}`.
Viewport is `{width,height}` and extras are `{stylesheets,nativeTransferred}`.
The provider returns the normal native transfer tree, including computed styles,
geometry, viewport and document height. A host that cannot provide native
layout must report this explicitly for a dirty previously native-transferred
document, never return stale geometry as if it were current. A pure guest-only
document can preserve legacy fallback when the provider returns null.

`__stasisSetViewport(width,height)` invalidates layout, permitting an embedder
to drive native viewport units and geometry. Width and height must be finite
and between zero and 100,000 px. Live tree ingestion bounds the number of
nodes and depth; JSON transport imposes its own nesting bounds.

## Observers

`ResizeObserver` samples native content/border box dimensions and
`IntersectionObserver` samples native rectangles, viewport/root bounds,
ancestor overflow clipping and thresholds. Observers coalesce at guest
microtask checkpoints; mutation feedback during delivery defers the next sample
to a timer, instead of permitting an infinite synchronous callback loop.
Observer subscriptions, previous sample state and closures survive snapshots.
Scrolling or changing the viewport also schedules an observation checkpoint.

This is not Chromium rendering parity: observer delivery is not tied to a
compositor or paint phase, intersection clipping is rectangular and approximate
for transformed or complex clipping shapes, visibility tracking and exact
browser resize-observer loop errors are not implemented, and text/layout
accuracy remains limited by the native engines. A detached/nonrendered element
does not reuse its old geometry. In-place native layout is deliberately honest
about unsupported behavior.


## Node / Vercel: native layout in the package

The package bundles assets/layout.wasm, a standalone import-free WASM
provider compiled from the exact same Rust native code. The JS host
registers the same reserved layout primitive as Rust, using the bundled
provider by default. The public one-shot provider creates an isolated instance per call. Each
active Node engine can now reuse its own bounded layout WASM instance and
parsed stylesheets; it is discarded on error, pool return, disposal, a
new restore or retained memory above 64 MiB. The cache key is the exact
ordered stylesheet text and scope, up to 2 MiB or 16,384 parsed rules. No
DOM, computed style, or geometry is cached or shared across engines. Rust
continues to compute from the current transfer. No third-party engine,
external service, network or native executable is involved.

~~~js
import { createEngine, restoreEngine } from 'stasis-x5-engine';
const tab = await createEngine();
tab.loadNativeDocument('<div id=box style="width:100px;height:30px">Box</div>', {viewport:{width:800,height:500}});
tab.eval("document.getElementById('box').getBoundingClientRect().width"); // 100
tab.eval("document.getElementById('box').style.width='30vw'; document.getElementById('box').getBoundingClientRect().width"); // 240
const snap=tab.snapshot(); tab.dispose();
const revived=await restoreEngine(snap);
revived.eval("document.getElementById('box').getBoundingClientRect().width"); // 240
revived.dispose();
~~~

loadNativeDocument loads the parsed native document; running page scripts
is a separate module/script step. The optional layoutProvider(tree, viewport,
extras) overrides the default but must honor the structured protocol and
must not report stale geometry as valid. A dirty previously native-transferred
document throws if the host cannot produce layout.

Build: rustup target add wasm32-unknown-unknown, then
sh guest/build-layout.sh. Both standalone and Node-package tests exercise
the shipped artifact. A cross-host regression checks identical live geometry
and listeners when transferring a page snapshot Node → Rust → Node.

## Validation

- The 100 → 240 px fixture now reports the new width and its sibling's x
  coordinate on the first in-page geometry read, without an explicit
  relayout call or new DOM nodes. Multiple mutations coalesce before one
  flush and repeated clean reads do not call the layout provider.
- Native and Node/WASM observer, stylesheet and viewport/scroll cases pass.
  Cross-host interop preserves DOM identity, listeners and updated native
  geometry in both directions.
- The standalone layout artifact is 877,807 bytes (about 857 KiB),
  with no WASM imports. The complete npm tarball dry-run is about 766 kB
  compressed. No network transport or external runtime is added by layout.

The guest bootstrap and internal host table changed, so earlier raw
heap snapshots fail the existing build/host-table identity checks. Create
new base images for this release. No persisted live heap is migrated.

## Text Range and caret geometry

Native inline layout exports final text-run quads and cumulative shaped advance
edges keyed by UTF-16 source offsets. The guest stores these on the existing
text nodes rather than guessing font widths. `Range.getClientRects()` and
`Range.getBoundingClientRect()` expose full/partial text runs across nested
inline spans or multiple parents, line wrapping, collapsed caret positions,
preserved whitespace, and surrogate/ligature clusters. Rectangles use the
same scrolling offsets, native translation, vertical-writing and projected
coordinate paths as the layout tree. Geometry and the Range's actual node
references survive a cold restore, and a dirty geometry query grafts new run
geometry onto those same nodes. Detached, hidden, and unrendered text does not
return a stale box.

This is native deterministic metric geometry, not pixel-perfect font-renderer
parity. The existing embedded shaping and bidi subsets apply; perspective
subranges interpolate projected run corners rather than exact glyph outlines.
Collapsed whitespace with no rendered glyph resolves a caret to the nearest
rendered source boundary; empty text and a collapsed element boundary can
return an empty list. Exact platform caret affinity, CSS tab stops, all bidi
isolates, live adjustment of Range boundaries to arbitrary DOM surgery, and
cross-parent partial extraction remain limitations. No fake viewport rectangles
are supplied when native layout did not produce them.

Relative font-size declarations resolve to computed px in the native CSS
cascade before inheritance, including percentages, em, rem, supported
viewport units and length math. A nested element inheriting a root 62.5%
size therefore stays at 10px rather than shrinking with each DOM level.
Relative line-height lengths resolve once as well; unitless line-height
remains an inherited multiplier. Native rem layout lengths use the computed
document root size, and viewport changes trigger re-computation.

## Real application verification: cascade, timers, and caret ranges

On the captured public Desmos calculator deployment (5.47 MB script,
743 kB stylesheet), the previous build timed out in startup after 100 s
with 61 completed native layout calls (median 1,441 ms; 85.1 s total).
Its main script completed in 55.3 s. The combined indexed cascade,
bounded parsed-stylesheet cache, corrected computed font sizes and
cooperative timer checkpoint completed the script in 14.5 s. It completed
90 native layout calls before the initial snapshot (median 164 ms,
19.4 s total); these are observed timings, not a guaranteed SLA or an
identical sequence of layout inputs.

The real calculator's published expression API added `y=x^2`;
the 20.45 MB snapshot restored in another process in 1.40 s, preserving
the same calculator instance and expression. A subsequent `y=x+1`
was stored and the expression-list DOM grew. All five actual page
scripts completed and no controlled harness step failed. This is
`PARTIAL_EXPRESSION_MODEL_PASS`, not graph-rendering or pointer-input
parity: one analytics initialization rejection remains and graph
pixel correctness was not asserted.

The actual deployed Svelte playground model was exercised through its
source-pane toggle, contenteditable beforeinput/input events, and original
CodeMirror view. The caret proof compares native selection geometry and
CodeMirror's `coordsAtPos` before and after a cold process restore.
The source word selection was 48 × 14 px and collapsed caret 0 × 14 px;
both coordinates and editor identity survived, with a further real edit
accepted. Run `STASIS_VERIFY_EDITOR_CARET=1 node bench/realworld/svelte-editor.mjs
freeze` and then `restore` after capturing/freezing the playground
with the matching build. This is `EDITOR_RANGE_API_PASS`; full browser
font rasterization, arbitrary writing modes and the compiled iframe
preview remain separate coverage.

Both public sources are fetched only by the opt-in real-world harness;
the page code, captured layout input, and session snapshots are not
committed. Use `bench/layout-cascade.mjs` with a captured native input
for repeatable single-provider timings and output hashes.

### Exact responsive-editor layout performance

A captured live Mermaid editor layout request (1280×800, 2,569 transferred
nodes, 693 element styles; compact wire enabled) exposed repeated native
cascade and transfer work rather than expensive geometry. The native phase
profile identified repeated custom-property registration projections/theme
copies and repeated initial-value filtering and style-vector assembly.

The native cascade now skips irrelevant registration resets, shares exact
same-base custom-property deltas within one bounded cascade, and reuses
the prior reset base for changes that are entirely non-inherited. The
transfer encoder precomputes the initial-value elision table, looks up
existing property/value strings by reference, and interns the custom
prefix separately from the ordinary suffix, assembling a full style
vector only for distinct styles. No selector matching, native geometry,
computed-style values, or transfer ordering are skipped.

On that exact request, two alternating native release helper comparisons
measured process CPU time of 5,209 / 2,903 ms before, 834 / 628 ms after.
The full native JSON transfer remained byte-identical (SHA-256
`2ff2b832e9d20950dd98b43007e506218519e800a257da7be2bd2fbd137b3de3`).
The standalone WASM provider independently returned identical 2,418,978
raw bytes before/after (SHA-256
`ead432fdfe51f0bf5f0d64ca09ef2ca645861ce92d831a8e06cb5f8d8c7db98c`).
With host exact-result caching disabled for this comparison, the
baseline cold portable call took 56.9 s elapsed under concurrent build
load; the candidate cold call took 4.92 s elapsed (2.34 s CPU), and
the second same-instance native computation took 3.26 s elapsed
(1.03 s CPU). More importantly, measured portable linear-memory
high-water dropped from 197,197,824 bytes to 33,030,144 bytes, within the
existing 64 MiB retained-provider admission limit. This is actual Wasm
linear memory, not process RSS. Timings are specific to the captured tree
and contended test host, not a universal speed claim. No resource or wire
capacity was raised.

The 50 native tests include distinct and identical custom-map identities,
registered inherited/non-inherited resets with/without initial values,
exact compact dictionary pair/style ordering, and preservation of
expanded transfer initial-value rules.
