# Experimental affine shader/texture stage

`assets/software-shader-stage.js` is a manually loaded, guest-owned
experimental primitive. It is not initialized by normal bootstrap,
registered as a Canvas context, advertised as WebGL/WebGL2, or linked to
a default renderer. The already host-authorized, partial WebGL1 canvas
provider remains separate. The primitive's opaque, owner-checked program
and texture handles, parsed ASTs, framebuffer bytes, and resources live
in the guest heap and can survive fresh-process snapshot restoration.

The strict bounded parser validates declarations, variable names and
read-before-write, input/output linkage, dimensions, assignment types,
swizzles, local variables, scalar/vector arithmetic, vector constructors,
column-major `mat3 * mat3` and `mat3 * vec3`, component-wise
`sin`/`cos`/`floor`, scalar numeric comparisons, bounded `if` blocks
that update initialized variables, pure nonrecursive expression-return
helpers with typed parameters, fragment sampler2D texture calls, and
explicitly initialized stage outputs. It understands simple
ES 3.00 `in`/`out` and Pixi's pre-normalization `attribute`/`varying`
shader snippets. It interprets typed parsed ASTs, not host eval, arbitrary
JavaScript, or string-matched application shaders. Its execution performs
actual affine triangle coverage, barycentric varying interpolation,
nearest-neighbor clamp-to-edge RGBA sampling, and byte framebuffer
writes. Pixel addresses are bottom-origin; input RGBA rows are in the
same bottom-origin order. A failed draw leaves the original framebuffer
unchanged. Uploads copy source bytes; update and deletion are explicit.

The stage accepts up to four live explicit contexts per guest, 2048px
individual dimension, 1 Mi framebuffer pixels, 8 MiB texture bytes,
32 textures, 16 programs, 16,384 triangle vertices, 8,192 shader source
characters, 2,048 tokens, 512 AST nodes, 64 variables, 32 nested expression/conditional
levels, eight helper declarations of up to eight parameters, bounded candidate fragments and 16 Mi expression/work steps per
draw. Disposing a stage clears its resources and frees its live slot;
methods on a disposed stage refuse access. Limits are experimental, not
reported as browser GL limits.

Not implemented: loops, arbitrary function bodies, recursive
helpers, early returns outside pure helpers, uniform blocks, structs,
general arrays or dynamic sampler indexing, general integer/boolean
variables, built-ins beyond stated math/texture functions, exact precision
qualifiers, perspective-correct interpolation/3D clipping, depth/stencil,
general blend equations, top-left raster tie rules, mipmap sampling, standard
WebGL2 state/error and buffer/VAO APIs, image decoding, worker canvas
binding, framebuffer objects, or renderer integration. Unsupported
syntax/type/operations fail explicitly. Therefore the existence of this
stage is not a claim of WebGL2 conformance or usable Pixi initialization.

## Regression evidence

```sh
node --test test/software-shader-stage.test.mjs test/software-webgl-raster.test.mjs
```

Three passing tests (including prior software WebGL1 primitive and canvas
integration) verify original shader examples with RGBA quadrant pixels,
real matrix transform and varying color modulation, strict refusal of
unsupported GLSL and foreign handles, resource count/texture bounds,
atomic framebuffer failure behavior, explicit disposal, fresh-process restore
and subsequent changed texture draw. Browser `getContext('webgl2')`
remained null.

## Actual captured Pixi 8.11 back-buffer blit shader

The original anonymous public Pixi 8.11.0 capture for `play2048.co`
contains a named `big-triangle` back-buffer shader (vertex 312 bytes,
fragment 217 bytes) and associated `aPosition` triangle geometry
`[-1,-1,3,-1,-1,3]`. The actual captured source performs vector arithmetic,
component assignment to vertically flip UVs, and `texture(sampler2D, uv)`.
The diagnostic extracts the exact quoted strings from the already
captured public bundle as data, without executing or modifying Pixi code,
and compiles them as-is. It uses an original synthetic 2×2 RGBA resource
to check the exact stage operation independently of actual site assets.

```sh
node bench/realworld/pixi-blit-shader-diagnostic.mjs <local-captured-pixi-bundle>
```

Actual result `EXACT_CAPTURED_PIXI_BLIT_STAGE_COLD_PASS`, bundle SHA256
`fecf0509a49c5954fff214a4ca2623f28b67ee7f8234daa34953f8491b0ad2d8`.
An 8×8 framebuffer rendered expected blue/yellow/red/green quadrants,
serialized a 1,373,291-byte full snapshot, restored those exact pixels in
a fresh process, then updated and drew a different RGBA texture yielding
white/black/cyan/magenta quadrants. Actual source and geometry were not
altered, but this is an isolated real shader stage, not Pixi's actual
renderer lifecycle or the visible 2048 game canvas. The other captured
shader families require further work, most notably uniform block/array
layout in other shader variants,
indexed draw/state/texture APIs and genuine composition. The modern
application-rendered-pixels end-to-end gate remains open.

## Actual captured Pixi particle shader

The same public bundle contains a particle shader with a 948-byte vertex
source and a 165-byte fragment source. It specifies real rotation using
`sin`/`cos`, translation matrix multiplication, varying UVs and
premultiplied color, its own pure `roundPixels` function, and conditional
pixel snapping. The original source resolves and executes through the
bounded compiler including the helper, conditional comparison, and
texture sample; no string-specific shader implementation is used.

```sh
node bench/realworld/pixi-particle-shader-diagnostic.mjs <local-captured-pixi-bundle>
```

Result `EXACT_CAPTURED_PIXI_PARTICLE_STAGE_COLD_PASS` on the same actual
source SHA256. Original synthetic triangle/texture/attribute data exercised
a 90° rotation and enabled snapping. The actual covered pixel was
`[80,13,25,64]` (including alpha/color multiplication). A 1,386,422-byte
snapshot restored those exact pixels, then a different texture, translated
triangle, disabled snapping and color modulation produced a new
`[40,200,50,255]` pixel in the predicted different region, retaining the
first. The full application renderer is not invoked and WebGL2 remains
unadvertised. The actual generated batch shader is addressed separately below; real renderer state and other shader families remain independent.

## Actual generated Pixi batch shader

`pixi-batch-shader-diagnostic.mjs` SHA-pins the already captured public
bundle and evaluates only its exact pure template/bit generator code to
obtain the actual three-texture batch shader at its source construction
boundary, without invoking the renderer. Constant-index sampler arrays,
exhaustive `if`/`else if`/`else` and definite initialization are interpreted
rather than assigning hardcoded shader colors. The exact generated source
was 1,828 vertex bytes and 671 fragment bytes. Three original synthetic
triangles exercised the actual array branches and texture sampling,
producing real red/green/blue pixels. A 1,361,964-byte snapshot restored
those exact pixels and a fresh draw updated only the middle texture to
yellow. Result `EXACT_CAPTURED_PIXI_GENERATED_BATCH_STAGE_COLD_PASS`.
This proves the actual generated shader algorithm, not the renderer's
packed buffer/VAO or framebuffer lifecycle. Direct GLSL batch globals in
this captured build are ordinary uniforms; other uniform-block variants
remain unsupported.

The stage additionally supports truthful bounded render-target texture
writes, clamp/repeat/mirror with nearest or bilinear sample interpolation,
explicit target viewport/scissor, additive blend equation with explicit
source/destination factors, and texture-region updates. These low-level
operations are being exercised by the separate experimental context
adapter; they do not configure a browser context by themselves.

## Explicit experimental WebGL2 resource adapter

`enableExperimentalSoftwareWebGL2(engine)` is a manually selected host
capability, separate from the default browser model and from the prior
WebGL1 subset. It installs the actual bounded software driver and returns
its real `WebGL2RenderingContext` from an opted-in canvas only. Without
that opt-in, `getContext('webgl2')` still returns null and no WebGL2
constructor is exposed. The adapter refuses unsupported attachment,
shader, buffer, sampling, and state commands through explicit GL errors;
its version strings identify the experimental subset, not a conforming
browser implementation. It advertises no extension, no depth/stencil,
no multisampling, no renderbuffer support, and no vertex sampler. Its
actual fragment texture unit limit is sixteen, actual maximum dimension
2,048, and framebuffer pixel limit 1 Mi. It supports packed float and
normalized byte / unsigned short attributes, VAO element buffer state,
indexed triangle drawing, actual shader interface reflection and uniform
uploads, RGBA byte texture storage and region update, simple framebuffer
color attachment, viewport/scissor and additive blend factors, bottom-up
readback and top-down canvas pixel interoperability. Non-mipmap min/mag
filters must currently match; unsupported combinations fail at draw.
Depth/stencil testing, renderbuffers, mipmaps, unimplemented GL commands,
arbitrary shader types and browser-equivalent exact error/lifetime
behavior remain outside the subset. Worker installation and transferred
OffscreenCanvas presentation require integration with the latest worker
and canvas source separately.

```sh
node --test test/software-webgl2.test.mjs
node bench/realworld/pixi-batch-webgl2-diagnostic.mjs <local-captured-pixi-bundle>
```

The real resource regression exercises a 24-byte packed vertex layout,
VAO/index state, normalized UBYTE and USHORT input, sampler array, actual
RGBA textures and subupdate, framebuffer scissor, incorrect state errors,
separate retained framebuffer pixels, and context identity across a
fresh process. The SHA-pinned exact generated Pixi batch shader also
passes through this actual WebGL2 subset (not merely direct stage calls)
using its known 24-byte interleaved attribute geometry layout, Uint32
index buffer, real three textures and uniforms. Actual result
`EXACT_CAPTURED_PIXI_GENERATED_BATCH_WEBGL2_COLD_PASS`: fresh process
restored RGB and clear background pixels, then green changed to yellow
on actual texture subupdate/indexed re-draw. Snapshot 1,394,611 bytes,
all checked GL error codes zero. The original application renderer has
not yet been exercised through this provider.

### Worker-owned transferred canvas integration

On the combined OffscreenCanvas runtime, the optional host creation
flag `createEngine({experimentalSoftwareWebGL2:true})` selects a distinct
bootstrap/fingerprint variant. The exact packaged graphics sources are
captured privately by the dedicated Worker constructor before page code
runs and appended only to its normal realm initialization; no public
arbitrary bootstrap setter remains. The main realm and dedicated worker
can acquire this actual experimental context. Existing frames and the
default engine remain unadvertised; the preexisting post-creation host
installer enables only the main realm. A cold restore of the selected
variant must explicitly supply the matching flag, and its mismatch is
rejected by the existing guest fingerprint check.

Successful actual default-framebuffer draws/clears publish top-origin
RGBA through the existing authenticated private Offscreen presentation
channel. Framebuffer-only writes do not publish. Context exclusivity,
transfer-before-context rule and resize validation stay in the canvas
realm. The actual worker regression (`test/software-webgl2-worker.test.mjs`)
transferred a contextless OffscreenCanvas, acquired genuine experimental
WebGL2 in a distinct worker, rendered a red triangle, received actual
placeholder pixels, froze/restored the worker/texture/framebuffer and
context identity in a fresh process, then rendered and presented a blue
triangle without losing the first.

On the canonical sixth native guest, actual transferred ImageBitmap
pixels are borrowed through the canvas realm's private raster source
reader and copied into the software texture, not surfaced through a
public bitmap byte property or substituted metadata. The worker test
transferred a real bitmap, uploaded it into the actual driver, closed
its source, and verified both worker readback and visible placeholder
pixels. Three main/worker/bitmap integration regressions passed.

The same explicit experimental host option also provides a separate
legacy WebGL subset context, sharing the real driver but exposing its
own `WebGLRenderingContext` identity, not WebGL2-only VAO/sampler methods.
This is necessary for the captured Pixi implementation's real
`getContext('webgl', {})` shader capability probe. The test compiles
an original trivial ES 1.00 shader through that actual context and
checks genuine capability values; contexts remain exclusive per canvas.
Sampler objects, per-channel color masks, and conservative no-depth/no-
stencil state are genuine driver state, while unsupported renderbuffers,
mipmaps, general uniform blocks, instancing and other operations remain
explicitly refused. The shader compiler continues rejecting unsupported
syntax, including shaders that have potentially unwritten outputs.

The diagnostic-only trace flag `experimentalSoftwareWebGL2Trace:true`
requires the explicit graphics opt-in and forms a distinct bootstrap
fingerprint. It logs bounded missing API/error details in the owner
without inserting trace packets into application listeners. The normal
experimental variant and production default do not log or proxy context
methods. The actual original application diagnostic is
`bench/realworld/pixi-actual-webgl2-diagnostic.mjs`.

### Actual renderer-selection requirement: stencil

The canonical sixth actual original app emitted exactly 18 SVG bitmap
requests and 18 actual bitmap transfers, and fetched its raw 76,868-byte
Rubik WOFF2 font successfully. It then explicitly failed with
`CanvasRenderer is not yet implemented`. Source diagnosis showed the
actual Pixi `Hi` support probe creates a legacy WebGL context requesting
stencil and only selects WebGL if the context's real `stencil` attribute
is true. It is not sufficient to add an API name or force the application's
renderer option. The experimental adapter now owns actual optional 8-bit
stencil and normalized depth attachments for requested default contexts,
plus bounded renderbuffer allocations and real color/depth/stencil
framebuffer completeness. Per-fragment stencil compare, fail/depth-fail/
pass operations, read/write masks and depth comparisons/writes apply
before RGBA updates. A deterministic shared-edge ownership rule prevents
adjacent triangles double-updating a common stencil edge. The explicit
context-loss extension really discards resources and reports loss;
restore recreates blank state rather than fabricating retained handles.
A context requesting stencil only advertises it if storage exists.

The native-canonical JS regression verified real masked-color results,
fresh-process restored stencil bits and opposite-region draw, genuine
packed depth-stencil framebuffer and a nearer-fragment depth result,
plus actual worker/bitmap presentation and context loss. Four tests passed.
No multisampling, general culling, polygon slope offsets, depth precision
parity, global shader language conformance or full application renderer
pass is inferred from these bounded operations.

The captured Pixi program source also applies actual GLSL object macro
aliases (`#define in attribute`, `#ifdef GL_ES`, etc.) and a shader name
macro prior to compilation. A bounded token-identifier preprocessor now
interprets object-like definitions and conditional branches with nesting,
macro expansion and output length limits. Unsupported directives,
recursive or excessive expansion and invalid definitions are rejected.

The actual Pixi WorkerAdapter `createCanvas()` has default width and
height **zero**. Returning null for that legitimate zero-sized support
probe also caused `CanvasRenderer is not yet implemented`, even with
real stencil support. The driver now creates genuine zero-pixel buffers
and real requested attachment capability, resizes the same context to
positive dimensions, and tests both zero-size probe and subsequent
pixels. The canonical revised native font artifact is used only for
fresh captures, never to restore an older guest fingerprint.

An opaque context (`alpha:false`, as requested by Pixi for an opaque
background) stores/reads default-buffer alpha 255 even when shaders or
clear colors specify another alpha; attached RGBA textures retain their
own alpha. The actual `premultipliedAlpha` option is reported truthfully
and premultiplied default buffer bytes are converted to straight RGBA for
canvas presentation rather than darkening translucent source pixels.
Regression tests cover both premultiplied modes and opaque readback.
Multisampling and a request to fail on major software performance caveats
still decline the context rather than making false capability claims.

The exact actual Pixi `Fr` program preprocessing functions were also
applied to the captured generated batch source (2,027-byte vertex,
898-byte fragment), then compiled through actual WebGL2 and indexed
packed resource API. Result `EXACT_CAPTURED_PIXI_GENERATED_PREPROCESSED_BATCH_WEBGL2_COLD_PASS`,
1,779,301-byte snapshot, real RGB before and green-to-yellow texture
subupdate afterward, with all checked GL error codes zero.

With the corrected seventh native font artifact and genuine zero-size
legacy stencil probe/opaque context behavior, the original actual app
again completed all 18 SVG bitmap transfers and raw font fetch, then
selected the Pixi WebGL path instead of the unimplemented CanvasRenderer
fallback. Its next actual worker init error was exactly
`'requestAnimationFrame' is not defined` in Pixi's `_requestIfNeeded`
ticker call. Dedicated worker RAF now uses the existing bounded worker
scheduler at the next cooperative 60 Hz host-clock boundary, with
worker-relative monotonic timestamp, distinct cancellation, and queued
callbacks preserved in the guest. An exact fresh-process test verified
no early callback, cancelled callback omission, first timestamp 17 ms,
and next queued frame timestamp 34 ms following cold restore. It does
not claim physical compositor/VSync timing. The subsequent original
application render gate remains separate.

The next actual RAF-enabled original-app run created the genuine Pixi
WebGL2 context, after the actual legacy stencil probes, and resized the
presented placeholder bitmap to 1,327,104 bytes. It processed 18/18 SVG
responses and the raw font, with no init error or unhandled rejection at
40 cooperative host ticks, but had not rendered visible pixels. A
captured format/type mapping read standard constants; the adapter now
provides their real numeric identifiers without claiming or successfully
performing unsupported texture formats. RGBA byte textures are the
implemented path. The actual capability shader generator (`As` and
`Rs(16)` from the public Pixi capture) builds a conditional fragment
probe with a potentially unwritten stage output. This is legal grammar;
compilation now accepts it, but attempting to draw a fragment whose
actual execution path omits output explicitly fails atomically rather
than fabricating pixels. Exact probe source SHA256
`cad3fe097c69266843d286d945a64de998b082206ab617aad544bb01d3899712`,
compile status true and GL error0, diagnostic
`pixi-probe-shader-diagnostic.mjs`. The actual app trace captures bounded
submitted shader source strings/status/hash. The boot gate now allows
up to 120 cooperative ticks and, if not yet ready or failed, saves a
same-fingerprint pending checkpoint for genuine continuation. It requires
visible actual canvas colors, exact SHA256 bitmap and actual model save,
real keyboard input changes both, and fresh-process identity/equality
before a second input. It never treats renderer initialization alone
as a full pass.

In the subsequent real original application run the exact submitted
16-branch shader SHA matched the capture, both actual generated batch
shaders compiled, and the application emitted its genuine `init`
response and `ready` event, removed its `opacity-0` canvas class, and
reported FPS. Its actual bitmap was still transparent. The precise
blocking real calls were `texImage2D(TEXTURE_2D,0,RGBA8,width,height,0,
RGBA,UNSIGNED_BYTE,ImageBitmap)` with actual 576×576, 108×108, 32×64,
and 144×144 resources, then real indexed draws. The nine-argument
WebGL2 TexImageSource overload now copies the actual privately owned
bitmap bytes, supports exact dimensions or bounded upper-left source
crop, and rejects an extent larger than the source before altering the
texture. The eight-bit RGBA byte and six-argument source overloads are
unchanged. Additional standard GL enum identities used only by Pixi's
format/type maps have their actual numeric values; that does not
advertise or implement unsupported formats. Missing texture state and
vertex/index fetch failures now produce explicit diagnostic reasons.
The worker regression validates actual transferred ImageBitmap through
nine-argument image upload and cropped subupload; a deliberately
oversized attempted source upload returns INVALID_OPERATION while the
previous real texture remains drawable. Both worker graphics tests
passed on the exact Eighth canonical guest. The final visible pixels,
real directional update and fresh cold continuation still require the
actual original game gate.
