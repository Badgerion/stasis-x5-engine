# Native geometry hit-testing

The active guest document exposes `elementFromPoint(x,y)` and
`elementsFromPoint(x,y)`. They query the existing native layout, not a
browser process or a guessed application control. Dirty geometry is
synchronously recomputed through the existing provider before traversal;
clean geometry is reused. Detached/inert documents have no viewport,
and points outside the viewport return null / an empty list. The
document element is included as the final in-viewport fallback per
CSSOM View.

The bounded implementation walks the flattened native geometry tree
(100,000 nodes, depth 512), separates stacking contexts and returns
unique elements in front-to-back approximate CSS paint order. It
accounts for positioned z-index, negative/positive groups, stable
same-z order, opacity/transform/fixed/sticky contexts, ordinary
block/inline/float groups, and flex/grid item ordering. An inner
large z-index does not escape an ancestor stacking context. There is
no new rendering or input authorization capability: this is a DOM
query over the owning document.

The native CSS cascade now correctly inherits `pointer-events`; an
explicit child override may re-enable hits. Native display:none,
visibility:hidden/collapse and backface-hidden boxes cannot receive
hits; opacity zero does not disable pointer events. Ancestor overflow
clips each axis independently using native client/padding geometry,
and scroll coordinates and viewport-fixed positioned descendants are
accounted for. The element and text-range rectangle offset path
now also respects a viewport-fixed containing block and assigned slot
ancestry, rather than subtracting scroll above a viewport-fixed box.

A shadow tree participates in the flat paint walk instead of painting
unassigned light DOM. A document query retargets shadow-internal hits
to the host (including closed roots) and preserves actual slotted light
nodes. It never reaches into a child iframe's separate document.
ShadowRoot-specific hit-test APIs are not claimed.

## Scope and limits

The current native layout has rectangular geometry, not a full paint
compositor. One in-volume affine transform can be inverted against its
actual native box; transformed ancestors, perspective and multiple
inline fragments use native bounding rectangles. Exact clip paths,
rounded corners, SVG painted-path/pixel masks and complete compositing/
stacking rules (including advanced filters and containing block
interactions) remain unimplemented. The native renderer's fixed boxes
under transformed containing blocks remain limited. This is a bounded
geometry hit-test, not pixel-perfect Chromium hit-testing or actual
pointer routing.

## Verification

```sh
node --test test/hit-testing-resume.test.mjs
```

Native tests cover nested z-index isolation, same-z order, real CSS
pointer-events inheritance/override, visibility, transparent hit
boxes, per-axis overflow clipping, visible overflow, native scroll
coordinates and fixed geometry, an affine transform's true local box,
detached-document refusal, closed-shadow retargeting, slotted nodes,
and real element identity and changed hit results after a fresh-process
snapshot restore. Existing native text range / live layout checks
continue to run with the shared offset path.

The native `pointer-events` cascade change is in `native/css.rs`; rebuild
`assets/layout.wasm` from the final integrated source rather than mixing
different layout binaries. The guest hit-test helper works on the
native style/geometry transfer shape and does not require a host-side
hit-test service.
