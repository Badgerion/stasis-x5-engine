# Media element DOM compatibility

Stasis exposes distinct `HTMLMediaElement`, `HTMLAudioElement`,
`HTMLVideoElement` and `HTMLSourceElement` DOM types in document realms.
This allows framework event handling to distinguish media nodes, rather
than treating every HTML element as media or fabricating a constructor.
Elements retain reflected source and control attributes, default media
state, volume/mute and playback rate control state, event handlers, and
pending unsupported-source notification across a snapshot.

There is **no audio or video decoder or streaming transport** in this
increment. `canPlayType` reports an empty answer; playback rejects with
`NotSupportedError`; ready state remains `HAVE_NOTHING`. Explicit
selection/load of an unsupported resource completes with a
`MEDIA_ERR_SRC_NOT_SUPPORTED` error, without contacting the resource.
Video dimensions and buffered ranges remain empty. The implementation
does not imply fullscreen, decoded frame output, audio playback,
MediaSource, media streams, or complete HTML media selection behavior.
No network or media host capability is added.

This addresses a concrete earlier Mermaid Live Svelte startup failure:
the deployed runtime's event-registration path checks
`target instanceof HTMLMediaElement`. The actual app advanced past this
check and subsequently imported the editor route including a 2.8 MB
Monaco module. Successful full diagram rendering and resumption remain
separate application gates, not inferred from the media DOM tests.

Run `node --test test/media-element-resume.test.mjs` for the independent
state, type, unsupported playback, no-egress and cold-restore regression.

## URL reflection performance follow-up

A subsequent trace of the genuine Mermaid Live editor startup localized
a prolonged post-font-measurement stall to Vite's preload helper
repeatedly reading existing `link.href` values. URL reflection formerly
called the generic `base[href]` selector against the entire document on
every read. Stasis now caches its first HTML base candidate by document,
invalidating on structural mutations and base href changes even during
suppressed parser/transfer mutations. Relative resolution still uses the
live document URL, including history changes. Shadow roots and template
contents do not supply the document base.

The regression verifies reordering, href removal/addition, detached
document/adoption, shadow/template exclusion, history and document
replacement, and cold snapshot restoration. It also checks that replacing
the page's public querySelector method does not intercept this internal
browser operation.

A Vite-shaped local diagnostic (500 href reads, 600 body elements, 100
preload links) produced the same resolved URL length sum (15,450) before
and after the patch; one observed run fell from 8,076 ms to 105 ms under
concurrent cloud test load. This is a diagnostic observation, not a
controlled benchmark. With the compact native layout patch also present,
the actual deployed Mermaid boot proceeded past the font-measurement
stall into subsequent native layout and application module imports.

## Inline CSS declaration priority

After the URL reflection bottleneck was removed, the real Mermaid app
returned a concrete initialization error from its scroll-lock component:
the actual editor route calls `document.body.style.getPropertyPriority`
to preserve existing overflow and pointer-event controls. Stasis previously
implemented this API for stylesheet rules but not element inline styles.

Inline declarations now use the same declaration parser, retain important
priority separately from values, serialize it into the actual style
attribute, and implement `getPropertyPriority`, third-argument
`setProperty`, reset/removal and case-sensitive custom property names.
The regression verifies real native CSS cascade against an important
stylesheet rule before and after a cold snapshot, not just getters.

The generic Mermaid diagnostic reached its 120-captured-resource test
budget (120 successful and 74 denied resolver calls). That test harness
capacity limit is distinct from the inline API error, and this is not a
full editor/diagram feature pass.

The inline priority fix subsequently advanced the actual deployed editor
past its previous initialization failure: the original live markup
contained a Monaco editor with code role, rendered lines container and
textarea input. The separate diagram parser/render gate is still open.
The diagnostic now permits up to 384 captured same-origin module sources (64 MiB aggregate)
for this specific app, rather than treating a test-fixture limit of 120
as an engine failure. The runtime's own source-count/size limits are
unchanged.

For the currently deployed Mermaid Live v13 assets, the opt-in strict
checkpoint probe uses the original Monaco module's public editor API
to execute keyboard input; it requires actual rendered editor lines and,
unless explicitly selecting the scoped editor-only diagnostic, actual
SVG graph nodes/labels and paths. It verifies an initial edit, persists
the live editor/model/DOM identities, and requires a different edit
after a fresh process restore. It is nonzero on an unproven feature.
The actual module URL is pinned to this deployment; if upstream
assets drift, refresh the capture and review the actual deployed editor
export before reusing it.

```sh
python3 bench/realworld/prepare.py mermaid
node bench/realworld/probe.mjs mermaid freeze
node bench/realworld/mermaid-editor-gate.mjs freeze
node bench/realworld/mermaid-editor-gate.mjs restore
# Separate scoped editor-only diagnostic (not a diagram claim):
node bench/realworld/probe.mjs mermaid freeze --editor-scope
node bench/realworld/mermaid-editor-gate.mjs freeze --editor-only
node bench/realworld/mermaid-editor-gate.mjs restore --editor-only
```

The optional native reference layout helper may be supplied via
`STASIS_REALWORLD_NATIVE_LAYOUT_HELPER` for this expensive real-app
gate. Uses are diagnostic; production portable layout remains separate.

The full patched cold boot reached 245 resolver calls before a bounded
420-second wall-clock diagnostic was stopped; no diagram result or full
app snapshot is claimed. Under the explicitly scoped 120-resource editor
boot, the first real app tick completed with 648 live elements and one
mounted editor. The recorded diagram-module and JSON-worker failures
were source denials at that capture boundary. The scoped boot option
checkpoints the mounted editor after that first application tick rather
than waiting for unrelated diagram and animation turns.

A fresh-process restore of a portable scoped 19,962,933-byte checkpoint
exposed the actual Monaco public editor model (default deployed Christmas
flowchart, CRLF line endings, width 380px, one rendered line). The actual
welcome-overlay button dismissed and the public keyboard input command
changed the real model to the requested first diagram code while retaining
the editor/model/DOM identities. The first strict test rejected its own
LF expectation because Monaco correctly retained CRLF, so the gate now
compares normalized request text while asserting exact raw value and EOL
across restoration. Actual rendered lines and the second cold edit are
still required before claiming a scoped continuation pass.

For expensive fresh captures, retain the trace locally and use
`python3 bench/realworld/mermaid-prewarm.py <trace-file>` to fetch observed
public module URLs and their explicit static imports with a bounded
parallel capture, then rerun the unchanged real app. It enforces 384 URLs,
8 MiB per source, 64 MiB aggregate. The previous stopped full run observed
245 unique actual URLs (244 cached at 7.87 MB), so sequential network
capture latency is distinct from native layout/guest execution cost.

## ParentNode.replaceChildren

The deployed Monaco contribution instantiated following real keyboard
input calls `element.replaceChildren(...nodes)` to update its derived
live element. The missing API previously interrupted the next guest tick
even though the original editor model had accepted the CRLF-preserving
edit. Stasis implements real ParentNode replacement with prevalidated
hierarchy, element/text/fragment insertion, duplicate-node move semantics,
document adoption, combined target mutation records, iterator and
connect/disconnect participation, and retention of moved node identities
and event handlers. The regression covers actual node replacement,
fragment emptying, native mutation records, invalid hierarchy leaving the
existing tree intact, and another replacement and click after cold
restoration.

## Scoped SVG selection

With exact observed sources prewarmed, the actual Mermaid app completed
its initial diagram computation: its real SVG held the deployed Christmas,
Go shopping and decision-node labels, 12 paths and 20 groups, including
after a fresh-process restore. Its post-render lookup
`container.querySelector(':scope > svg')` nevertheless returned null in
Stasis, producing the actual upstream `graph-div not found` error.
Document/element queries now carry their actual selector scope through
compound, complex and nested selector matching; `:scope` refers to the
query element (or the document element for a document query), with direct
child/descendant distinctions. The regression exercises real inserted
SVG markup and checks the identical graph element after cold restore.

The next actual full-budget checkpoint (`probe.mjs mermaid freeze
--first-editor-checkpoint`, with the matching native layout provider and
prewarmed exact public sources) completed its first tick in 141,874 ms.
It resolved 272 real module requests, mounted 711 DOM elements and one
Monaco editor, and serialized a 25,050,666-byte full snapshot from a
157,483,008-byte guest heap. A fresh process restored the actual editor
and generated SVG (12 paths, 21 groups), including the original diagram
labels. No unhandled promise rejection was present. This removed the
previous `graph-div not found` error. The strict two-edit continuation
was still blocked, this time by the upstream SVG pan/zoom plugin's
`createSVGMatrix()` call during its scheduled update after the actual
welcome-overlay action. Guest stack diagnostics confirmed the exact
missing API (`Co4fto_8.js:4:36036`). Standalone SVG affine matrices and
points now exist with genuine math, identity and snapshot behavior; see
[SVG affine geometry](svg-affine-geometry.md). This initial full
checkpoint predates that final matrix change and does not establish
editor/diagram continuation or rasterization parity.

Post-matrix verification, using the same actual source cache and matching
native layout provider, completed the full boot checkpoint again. The
first actual tick took 79,164 ms; 272 module requests mounted one editor,
62 SVGs (including application icons), and one textarea. The native
snapshot was 24,970,193 bytes and the guest heap 157,089,792 bytes. There
were no step errors, console warnings/errors, or unhandled rejections;
the previous pan/zoom startup warning no longer occurred. The strict
fresh-process editing gate remains separately evaluated.

After the clean post-matrix boot, the actual welcome overlay was dismissed
using its own button. A real editor-ready checkpoint was saved. Both the
strict multi-line and separately named single-line genuine keyboard
commands accepted the requested diagram code, retained the same editor,
model and DOM node, and preserved Monaco's CRLF convention. Neither
subsequent strict graph/view gate completed within its 240s / 180s wall
bound; therefore no edited graph checkpoint or two-edit cold continuation
is claimed. The next diagnostic traces actual module imports, layout
calls and guest tick boundaries separately.

The actual Monaco viewport diagnosis identified a second independent
native CSS problem: its reported width was 380px but height only 5px,
with line-height 19px. The captured deployed Tailwind stylesheet uses
Media Queries Level 4 comparisons (`@media (width>=40rem)` and related
breakpoints). Native layout had omitted these and used a hard-coded
viewport for older media features. At 1280×800, the actual desktop navbar
incorrectly displayed mobile grid and occupied 709.64px, leaving only
90.36px for main content. On the exact same 668KB captured live DOM,
CSS, viewport and options, recognizing the responsive ranges gave a 24px
top bar, 150px desktop navigation, 626px main content, 366px editor card,
and 378.5×208px Monaco wrapper (previously 380×0px). The existing editor's
own inline dimensions await its resize callback/public layout calculation;
this comparative native provider result is not an edited diagram gate.
The native CSS regression tests the actual width/height viewport,
legacy colon syntax, MQ4 operators and chains, nested breakpoint rules,
orientation, unsupported units and desktop/mobile cascade, with all nine
native CSS tests passing. The parsed-sheet WASM cache includes viewport
in its key. This patch addresses native CSS conditions; guest
`matchMedia` and remaining media feature coverage are separate concerns.

A separate real guest/provider comparison subsequently confirmed the actual
application's own resize path: after restoring the genuine editor-ready
snapshot and invalidating its unchanged 1280×800 viewport, a normal
geometry read with the corrected native range provider updated the real
Monaco editor from 380×5 to 378×208. `getVisibleRanges()` covered source
lines 1–7 and all seven original diagram source lines appeared in the
real DOM. No app CSS, code, viewport size or editor model was substituted,
and no manual public editor layout call preceded that observation. This
confirms responsive multiline editor layout, but not the still-pending
edited SVG and two-edit cold restoration gate. The portable layout asset
must be rebuilt after integrating this native CSS source change before
running the final release gate.

The traced comparative range-provider gate reproduced the original seven
rendered lines, accepted real multiline keyboard input, and then expired
its 180-second wall budget before achieving the strict edited graph/view
predicate. Six guest ticks completed (34.712s, 49.783s, 31.584s, 12.008s,
8.019s, 9.691s), with 34 observed native layout calls and no external
module resolution during the trace. It was not a source-capture timeout
or a new confirmed unresolved interface exception. A fresh exact combined
candidate must use the bounded native layout cache and cooperative layout
observation fixes, then run the stronger multiline predicate (actual
Monaco visible range including lines 1–2, at least two rendered view lines,
positive layout height, real SVG labels/paths/groups and another edit
following fresh cold restoration).

## Responsive multiline editor and actual SVG continuation

The next packaged-portable candidate combined the real MQ4 viewport
media range evaluator, column flex cross-size measurement, compact
style transfer, bounded exact native layout result cache, and
per-cascade custom-property reuse. The previous 1280×800 capture
computed a collapsed 380×5 Monaco editor with only line 1 mounted:
desktop `sm:flex` rules were not applied, and the mobile navigation
grid consumed 709.64 of the available 800 pixels. The responsive
range and flex fixes restore real Monaco geometry (378×161) and all
seven original visible/rendered lines without an application sizing
override. See the [native layout performance evidence](live-layout.md#exact-responsive-editor-layout-performance).

A former strict edit had a genuine runtime failure in the app's
Svelte animation transition: `Animation opacity outside bounds`
on valid authored overshoot. Computed opacity now clamps per CSS
Color rules while retaining authored keyframes; see
[Web Animations](web-animations.md). With that fix, a separate apparent
graph failure was a **test false negative**, not a missing rendered
diagram: the actual SVG used adjacent tspan line elements, whose
standard DOM `textContent` concatenated `Stasischeckpoint` and
`Snapshotretained`. The strict gate now reconstructs each separate
SVG label from its real direct tspan line groups, records raw SVG
text and span coordinates, checks actual nonempty path data, requires
placement in Mermaid's original preview `#container`, and preserves
SVG/path object references and exact label/path data across a cold
process. It never takes diagram labels from the edited model or
merely strips whitespace across unrelated text elements.

The fresh packaged run used the exact captured public Mermaid HTML
(SHA-256 `c3f69349e1684ce552fd8ef8334713b2d91342719a2cf4fbf4f4600f96aaa003`)
and its original 272 module requests. No app source, CSS, editor
geometry or rendering functions were replaced. The new image boot
mounted one Monaco editor, 62 SVGs (including icons) and one textarea:
first actual tick 134.181 s under shared test load, full boot
checkpoint 25,459,836 bytes from 162,856,960 bytes of guest memory,
no step errors, network requests or unhandled rejections.

The actual welcome-overlay button was clicked. The original Monaco
keyboard command edited the two-line source to
`flowchart TD\n A[Stasis checkpoint] --> B[Snapshot retained]` while
preserving its CRLF convention. Both edited visual lines were
rendered and visible. The new actual `graph-3` SVG contained two
distinct text labels, each with real tspan lines at y=-1.75 and12.25,
two nonempty path d attributes, and seven groups. The strict freeze
reported `MERMAID_EDITOR_FROZEN` (PID 19, 30,101,533 bytes).

A different Node process (PID 28) restored that edited image in
13.353 s. The exact first graph's label elements, coordinates and path
strings compared equal, its SVG and path object references remained
identical, it was still in the real preview container, and the
original editor, model and DOM node were identical. A second real
multiline keyboard command produced the distinct `graph-4` SVG in
the same preview with the new labels `Stasis restored` and
`Cold continuation`, two nonempty paths and seven groups, while
both new editor lines were rendered and visible at 378×161.
The original single-edge topology produced the same path geometry
with new SVG identity and labels. The exact result was
`MERMAID_EDITOR_COLD_PASS`, no console errors/warnings, unhandled
promise rejections, new module requests or network requests.
This is an actual multiline editor/diagram generation and
fresh-process continuation pass, not general SVG rasterization,
media decoding or full browser parity.

Reproduction from one unchanged public asset capture:

```sh
node bench/realworld/probe.mjs mermaid freeze --first-editor-checkpoint
node bench/realworld/mermaid-editor-gate.mjs freeze
node bench/realworld/mermaid-editor-gate.mjs restore
```

Set `STASIS_REALWORLD_TRACE=1 STASIS_REALWORLD_TRACE_LAYOUT=1` for
actual packaged native layout timings and exact per-engine cache
telemetry. The opt-in `--ready` first-edit retry uses only the genuine
pre-edit checkpoint made by the exact same guest image.

Exact artifact identity for the recorded run:

- Guest image ABI `guest-wasm-quickjs-2`, fingerprint
  `521294818e4aa365b6d61e0a8073af960b37ba22a8c9b07a1fc5668e5bb7eda0`.
- Guest WASM SHA-256
  `2710eb2318291817d8551e3bd1ac8dcc3f9171f0d95d6af7eada549db05009c3`;
  guest bootstrap source `assets/guest.js` SHA-256
  `039380c12853616e10ab113c1eaa004bc82d8fbc1c6e21e299742e78b4ebd05a`.
- Packaged portable layout WASM SHA-256
  `6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278`.
- Edited full snapshot SHA-256
  `d67fd0ba02a8bd43d494361b57c4253fd020ee933a68e0944a0bd2c2d65e30a0`,
  30,101,533 serialized bytes / 321,781,760 guest linear-memory bytes.
  This is not an aggregate process RSS or production memory certification.

### Exact Eighth packaged runtime regression

The genuine multiline Mermaid gate also passed from a fresh boot on
Eighth core `6c6e9032d67951a097e926d109c86719c1cd1dbe`, including
the later native static/variable WOFF2 and dedicated-worker animation
frame changes. No previously frozen image was copied or reused. The
original authorized HTML SHA-256 remains
`c3f69349e1684ce552fd8ef8334713b2d91342719a2cf4fbf4f4600f96aaa003`;
the unchanged 275-file module cache digest (sorted URL-hash filename,
colon, file-content SHA-256, newline) is
`545662465e4bff8e157aeb377c30a1940a04364f7d6618112f87f8a54c22d437`.
The normalized captured manifest, excluding solely its local HTML
path, SHA-256
`a251ef414cb88466f803946e497931626886b73e8077931e97a088e38575b938`.
The cache digest was identical before and after all phases. No app
source, CSS, font bytes or sizing was substituted; the packaged
portable provider and ordinary host clock were used.

Fresh boot PID 8 resolved 272 genuine module requests, mounted the
actual editor, 62 SVGs including application icons, and one textarea,
with no network requests, errors or unhandled rejections. The initial
real script tick took 96.694 s under current shared load. The 13
native layout calls were each at most 1.962 s. Boot full image
25,554,272 bytes / 164,167,680 guest linear-memory bytes (SHA-256
`6c4fc31eae4a266a26d17890fc945cbef564a827eb272912aa3920886fbe1240`).

Actual fresh continuation clicked the deployed welcome-overlay button,
mounted seven original visible/editor lines, then performed the real
multiline keyboard edit. Both edited lines were rendered and visible
at 378×161. Its actual placed `graph-3` SVG had two label text
elements with direct tspan lines at x=0, y=-1.75 and12.25:
`Stasis` / `checkpoint`, `Snapshot` / `retained`; two actual
paths `M84,60L84,96.5` and `M84,106L77.61,95.5L90.39,95.5Z`,
and seven groups. The strict first edit returned
`MERMAID_EDITOR_FROZEN` PID18, 29,965,173 bytes /
327,942,144 guest linear-memory bytes (SHA-256
`8107da0a0d019ce97e0012be59a57982344e3f2de95f5355502ba718554ebe53`),
with no console errors, network or unhandled rejections.

A new process PID27 restored in 5.017 s and verified exact first SVG
label/path data, original SVG/path references, original Monaco
editor/model/DOM references and placement in the actual preview
`#container` before another edit. The second real multiline keyboard
edit rendered both new lines and a distinct `graph-4` SVG in the
actual preview, with `Stasis restored` and `Cold continuation`
represented by their respective tspan line elements, two nonempty
paths and seven groups. The single-edge topology is unchanged, so
path geometry is correctly identical while the actual SVG object and
labels are new. Result **`MERMAID_EDITOR_COLD_PASS`**, no console
logs, errors, unhandled rejections, network or cold module requests.

All three full snapshots encoded the exact guest-image fingerprint
`20c9bcb7d7e3b498d71db9b16493da5e456cc1566b50978aba0f4a70ee52f357`.
Guest WASM SHA-256
`cf7f5c1fe7aab97880ebfd3510b68d1488c9394a4633129ee1a4d69e4fe34e62`,
guest.js SHA-256
`039380c12853616e10ab113c1eaa004bc82d8fbc1c6e21e299742e78b4ebd05a`,
packaged native layout WASM SHA-256
`6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278`.
Each of the genuine fresh boot, first edit and cold continuation ran
with an independent 600 s outer bound. This is exact Eighth
real-app functional regression evidence, not a memory/RSS, universal
startup-time, media decoding or complete browser parity assertion.
