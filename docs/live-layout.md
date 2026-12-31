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

The conservative invalidation unit is the whole document. Flex/grid sizing,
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
provider by default. It creates an isolated layout WASM instance per
computation and caches only the compiled module. No third-party engine,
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
