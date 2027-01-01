# Native layout transfer capacity: Monaco-heavy live documents

The previous exhaustive Dillinger gate saturated the existing 64 MiB
host response limit after the actual Monaco 0.55.1 theme was installed.
The native layout result repeated inherited custom properties for every
element. Increasing a host buffer would not fix the underlying cascade or
guest memory problem.

## Implementation

- Preserve the original public expanded native transfer schema by default.
- On explicit compact transfer requests, encode each property/value pair
  and each full computed style once; reference styles by index.
- Share unchanged inherited custom-property maps within the native cascade.
  Registered non-inheriting properties reset correctly; own winning values
  create a separate map only when they differ. Ordinary layout properties
  retain the same cascade and used geometry.
- Produce the compact dictionary directly from shared native maps before
  serialization. Reuse immutable decoded guest computed maps only for
  identical values; public CSSOM declarations remain independent.
- Keep both input (16 MiB) and output (64 MiB) limits, exact styles,
  text fragments, geometry, and stylesheet sources. No truncation or
  implicit resource access. Rebuild the dictionary per layout; no remote
  provider cache is needed to resume a snapshot.

## Measured on actual deployed Dillinger

Actual unmodified site and pinned public Monaco editor assets were captured
through the existing real-world harness. The cold draft metadata checkpoint
was restored into a separate process before the production editor mounted.
The actual injected 136,320-character Monaco codicon/theme style sheet
contains more than 1,700 VS Code custom property declarations.

An unoptimized 1,213-node live layout held 57,155,205 bytes of computed
style maps alone (before geometry and other payload). A later 1,340-node
layout had 63,495,623 bytes of computed maps, plus the other fields.
On this concurrent test computer the corresponding native portable calls
took 41–50 seconds. Compact encoding alone reduced the first heavy tree to
roughly 2.77 MB but still took about 39 seconds because it cloned inherited
maps before encoding. Shared native cascade and direct dictionary encoding
reduced the corresponding real call to 2,750,266 bytes in 1.864 seconds.
Across the new editor freeze, 37 native calls (including inert parse) took
61,986 ms total, with largest output 3,542,917 bytes. Native provider and
full guest turn timings differ; these are not whole-page startup timings.

A synthetic capacity regression with 1,700 custom properties across 1,700
elements represents more than 64 MiB of repeated expanded declarations.
The compact native output remains below 3 MiB with exact declarations and
geometry intact.

## Reproduction

Capture anonymous public inputs and run the real app gate in separate
processes (the helper is optional; default is the packaged portable WASM):

```sh
python3 bench/realworld/prepare.py markdown
export STASIS_REALWORLD_REUSE_CACHE=1
export STASIS_REALWORLD_LAYOUT_DIAGNOSTIC=1
node bench/realworld/dillinger-drafts.mjs freeze
node bench/realworld/dillinger-drafts.mjs freeze --editor-from-draft
node bench/realworld/dillinger-drafts.mjs restore --editor-from-draft
```

The gate requires actual local document-manager controls, keyboard editing,
rendered Monaco view lines, actual sanitized Markdown preview, explicit
local session save, cold-render state identity and a further real edit. It
never substitutes application code. The optional diagnostic reports
aggregate wire sizes/counts and native timing only.

At this stage the actual first-edit freeze passed with a 23,920,792-byte
snapshot, 7 rendered view lines and exact sanitized/persisted markup.
Cold restore recovered the same model, editor DOM, preview and complete
first-edit UI state, and a second actual keyboard edit rendered and saved
the new sanitized output. The extra post-edit worker pumps exposed a
separate dedicated-worker inbox count-pressure failure, not layout wire
capacity. That separate scheduler regression is tracked in the worker
pressure tests; a strict full editor pass also requires the final pumps
to complete.

The next directional pressure diagnostic confirmed one owned worker's
inbox/outbox counts of (128,1), (120,9), (112,17), (104,25), (96,33),
(88,41), (80,49), (72,57), (66,63), and (65,63) across bounded turns.
The actual delayed Monaco exception still arrived after counts fell to
(61,63), supporting a rejected `postMessage` in the earlier Promise-job
producer burst, rather than a new failure at that later count. The app
did save the real second edited body and retain model/DOM identities; the
complete gate is not proven until such deferred errors disappear.

The next bounded checkpoint implementation services an independently
ready dedicated worker's pressured inbox at the outer native Promise-job
boundary, without dispatching parent events. It drains that worker's own
pending jobs in first-in-first-out order, delivers at most one incoming
message, and drains its own microtasks again. Main jobs retain their
relative order. The existing global job/interrupt allowance, an additional
128-attempt pressure limit and a 500,000-entry job scan allowance bound
this work; no queue capacities are raised. It never executes this
relief during a nested parser/classic checkpoint or a clone transaction.
Unready workers and an over-quota synchronous producer still retain
normal quota behavior.
