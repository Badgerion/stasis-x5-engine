# Bounded WebGL state and shader-resource compatibility

Static inspection of the real Figma prototype renderer glue identifies 12
named WebGL methods absent in the earlier bounded experimental adapter. This
milestone implements six coherent operations on the **actual existing
software raster and resource state**, not site-specific shims. WebGL remains
explicitly opt-in; no Figma rendering or unrestricted WebGL conformance
claim.

## Applicable primary specifications

- [Khronos WebGL 1.0 specification, stencil separate mask/reference and constant blending limitations](https://registry.khronos.org/webgl/specs/latest/1.0/).
- [Khronos WebGL 2.0 specification](https://registry.khronos.org/webgl/specs/latest/2.0/), read as extension of WebGL 1.0.
- [Khronos OpenGL ES 3.0.6 specification](https://registry.khronos.org/OpenGL/specs/es/3.0/es_spec_3.0.withchanges.pdf), per-fragment blending and stencil and clearing rules.

## Implemented behavior

- `blendColor`: actual per-context clamped constant RGBA, returned by the
  state query as a fresh Float32Array. The four constant color/alpha blend
  factors participate in true RGB and alpha fragment arithmetic. The RGB
  source/destination constant-color vs constant-alpha conflict raises
  INVALID_OPERATION without changing prior state, per WebGL. Existing
  native kernel handles the same exact old blend factors; new constant
  factors take genuine portable fallback. Neither native C nor Wasm changed.
- `stencilFuncSeparate`, `stencilMaskSeparate`, `stencilOpSeparate`: retain
  real front/back function, reference, mask and action state; unified
  setters apply to both faces. Triangle signed window-space winding, with
  current frontFace setting, selects actual per-fragment state. Stencil
  failure, depth failure and pass mutate the actual attachment; draw-time
  equality of effective front/back read/write masks and clipped refs is
  enforced against present eight-bit stencil attachment (WebGL restriction).
  Clearing uses only the front stencil write mask; it is not a draw operation.
  Mask bits above the actual stencil size do not incorrectly invalidate a
  draw. State query enums report actual stored values; ref queries clamp to
  the available stencil bits.
- `flush`: guest software rendering and clearing are already synchronous,
  so after execution there are no queued GPU commands to submit. It leaves
  actual pixels and rendering state unchanged; no false hardware dispatch.
- `getAttachedShaders`: returns a new array of actual attached shader
  objects with original identity. Attachment counts and deletion flags
  preserve a shader while still attached, and a deleted current program
  until it is unbound; last-detach/release destroys the resource. No loss of
  the linked executable when a shader is detached. Invalid/deleted program
  queries report an error and null. Real shader and program deletion state
  and exact object identity continue across a cold checkpoint.

No new texture-level, UBO, or integer shader API is exposed. The remaining
six direct named calls in the Figma glue inventory are explicitly deferred:
bindBufferRange, generateMipmap, getActiveUniformBlockName,
getUniformBlockIndex, uniformBlockBinding, vertexAttribIPointer. Real
mipmap generation needs actual mip texture storage, sampling/LOD and
completeness; this renderer currently only stores a base texture level.
Uniform-buffer calls need real shader uniform-block layout and binding;
integer attribute pointers need genuine integer shader input types and
fetch. They must not be represented by name-only methods. Existing
limitations (general GLSL, full clipping/perspective, instanced draws,
texture formats, WebGPU, true GPU acceleration, culling and broad WebGL
state compatibility) remain.

## Independent exact stage-two package proof

Test base source `f8acffcca11c0cc7471dcdf72269357ad8a4e749`,
guest SHA-256 `17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061`,
layout SHA-256 `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.
Graphics source commit `c4220be0a3a4c0a7dbe28a754641085518cdb983`.
The stage-three source was not used for package tests before its compatible
guest build; its old guest lacked the new nested-Wasm setter. The exact
stage-two package is genuinely matched source/binary.

```sh
node --test --test-concurrency=1 test/software-webgl2-state-resume.test.mjs
node --test --test-concurrency=1 test/software-shader-native-raster.test.mjs \
  test/software-shader-stage.test.mjs test/software-shader-raster-inner.test.mjs \
  test/software-webgl2.test.mjs test/software-webgl2-worker.test.mjs
```

All three new standalone package tests and all nine preexisting graphics
regressions pass. Actual RGBA readbacks prove constant blending (source
and destination mixing, not just a state query), canvas presentation after
flush, both stencil winding classes with separate functions and operations,
atomic invalid draw, front-only masked stencil clear, EGL-style depth-fail
and stencil-fail actions, and later changed pixels with state/identity
retained by a distinct cold OS process. A deleted attached shader and
current program likewise survive cold restore, keep rendering while
attached/current, and genuinely retire after detach/unbind. These are
generic fixtures derived from the cited standards, not an unmodified full
Khronos conformance run.

The native/fallback differential test continues to exercise every prior
sampler/wrap/blend combination at exact bytes, including the restored draw.
The added constant-factor variant compares both engine variants and
asserts actual trace excludes native kernel invocation for that variant;
old supported factors still produce the real native trace. Previous
worker/offscreen, transferred ImageBitmap, exact inner-loop raster,
texture/transform and framebuffer/stencil/depth regressions all passed.

## Actual original Modern2048 offline cold regression: pass

Replayed the unchanged captured public Modern2048 app from the independently
prepared earlier source cache. Original HTML SHA-256
`38b51be1c7762d6cf6095ef0cea4690f14dd6d9acab2a366c11a51f60c3ee929`,
original input manifest before path-only local copy SHA-256
`78e899b39b5ca7ec88d0d044ceed709e026e0b6d079fe4014af9aae334567057`.
Only 16 existing cached public input files were copied; no earlier saved
game state or snapshots. The original HTML was copied byte-exact and
the manifest's absolute HTML pathname rebased locally. The harness
`bench/realworld/pixi-actual-webgl2-diagnostic.mjs` ran unchanged in two
separate Node OS processes (boot followed by restore). A local executable
that immediately refuses all curl invocations was placed first on PATH,
ensuring offline-only execution. No invocation occurred. Optional external
telemetry remained denied; no ambient network was enabled. Five original
module captures and two original captured GET responses were served from
the cache. Cold continuation needed zero new resource requests.

- Original visible ready at tick 55, all 18/18 actual SVG transfers, genuine
  native 102-vertex 576×576 rendering, 302,776 nontransparent pixels in
  the 1,327,104-byte buffer, 124 observed colors. Its initial framebuffer
  SHA-256 was the same as the earlier actual initial frame:
  `e15fd95ec9086fab3911cba272f84d5fe3a5cef42e50a961550dd87190b02d0c`.
  Initial model 2,170 bytes, SHA
  `e2985b28c977807adacf4d5df640574578a367bef01385f574eea3203fb5defa`.
- Real ArrowLeft changed original model to 2,454 bytes, SHA
  `fd67609a0b3db41c92000fccca6f6799d725f541f08c842e98f4de16917c2f95`,
  and framebuffer SHA
  `b7cf1edf702c0b1dc3ffd48a36e688c87c5a04b7320cccea5d76aeec6dccbca8`
  with 358 observed colors. Native 138-vertex draws continued. The
  full advanced snapshot is 8,859,766 bytes SHA-256
  `bbfef4c0ef1a925741919ea33298d176bff8b5782ff248986846fda7cc153330`.
- Independent cold process asserted exact retained canvas identity,
  visible class, model hash, and complete bitmap hash **before input**.
  Real ArrowDown changed the original model to 2,811 bytes, SHA
  `e11dd0f9d5182006698c51a178c29147b3c35518e21bd2ba8b145e6576b474d8`,
  and framebuffer SHA
  `06c70b69d46a9ea493831db0fecf9c8f06eb90fcb2b8fd921ac3f7c576357fb6`,
  with 237 observed colors, original visible score changing from 0 to 4.
  Canvas identity retained; genuine native 138-vertex draw continued.
  Zero worker errors, unhandled rejections or new resolver/network calls.

Both processes exited zero, result
`ACTUAL_RENDERED_GAME_COLD_CONTINUATION_PASS`. This proves the original
app's actual captured worker/WebGL rendering and cold interaction survive
the graphics-state change. It does not establish Figma rendering, broad
WebGL or GPU parity. Game model hashes may differ between new runs because
the original game uses its own state/randomness; the test asserts the
exact per-run hashes through restore, not fixed randomized values.
