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

## Exact subsequent packaged Dillinger readiness regression

The later combined guest/layout build exposed an independent *application
readiness* race in the public Dillinger benchmark. The original gate
considered Monaco ready from its mounted model, geometry, rendered line,
and initial Markdown heading alone. On that build a genuine keyboard edit
changed the Monaco model and rendered seven editor lines, but after 60
checkpoints the application store, saved draft and Markdown preview still
contained the original 2,507-character Welcome document. There were no
unhandled rejections. This is a failed prior-gate attempt, not a rendering
pass.

Inspection of the actual captured Dillinger app wrapper shows its
`onDidChangeModelContent` callback is attached in a React passive effect
following editor creation. The corrected gate observes the original
application callback in the pinned Monaco event-emitter listener records;
it does not attach, fire or replace a listener. At the old readiness gate
there were 21 internal listeners, the app's content-change callback was
absent, 22 timers were due, and worker queue pressure was only 2. After two
genuine native checkpoints the original callback appeared (22 total
listeners, 7 due timers, pressure still 2). This directly distinguishes
application listener readiness from worker backpressure or the Markdown
renderer. Neither the guest nor app logic was modified, and the previous
strict keyboard, store, sanitization, save and identity assertions remain.

The original public captures were reused without changing their bytes:
Monaco 0.55.1's `editor.api-CalNCsUg.js` SHA-256
`c10d0058fe0ee5d2c46c3b6cbb28474407be5d45ada35973f3230561f82c4de5`,
editor worker SHA-256
`816b0b9a5aa5626cbd29b19cf74a792829badeb8292316b88b1046dc0ecf2b4c`,
and captured Dillinger wrapper chunk SHA-256
`cb9efceee9df0ee59e6cf97f1e713745e799e0c3bf7cd512896986aefb791869`.
The exact portable guest/layout SHA-256 fingerprints for this repeat were
`2710eb2318291817d8551e3bd1ac8dcc3f9171f0d95d6af7eada549db05009c3` and
`6c5d3ab2d4a9dce05d0679560bec72bfdcc0a2b13a83db2523a7a36a576e78f6`.

The corrected `dillinger-drafts.mjs freeze --editor` produced the actual
heading Stasis editor checkpoint, bold text, seven rendered lines and
139-character model/current-store/saved-draft values. The live sanitized
preview preserved the image and link elements while removing the unsafe
handler and URL. The 23,369,621-byte checkpoint restored in a distinct
Node process (PID 5 to 13; 11,254 ms under shared compute load), preserved
the exact model/editor/DOM/preview identity and original attached app
callback, and accepted a fresh keyboard edit. The actual new heading
Stasis editor restored, strong again text, seven rendered lines and
147-character persisted values passed the same sanitization assertions.
No unsafe script ran and there were zero unhandled rejections in either
phase. The expected unrelated ad script remained denied; no resolver or
network call occurred during restore. The gate is a real application
interaction and cold continuation, not general readiness for all React
apps or a claim that pre-subscription input is captured by the upstream
application.
