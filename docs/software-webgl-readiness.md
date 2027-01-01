# Initial software graphics checkpoint: modern 2048 / Pixi

This is not a WebGL implementation, a modern 2048 rendering pass, or a
claim of Chromium parity. It records the actual deployed site's remaining
gates and tests an initial guest-owned software raster primitive.

## Actual deployment

The anonymous public capture of `https://play2048.co/` on 2027-01-01
loaded the original index application (371,999 bytes), MessageBroker
(266,019 bytes) and PixiJS 8.11.0 bundle (495,292 bytes). The app's
scripts completed; its existing Svelte shell, displayed score and
serialized local game model mounted. Its only game canvas remained
300×150 and had the actual `opacity-0` class. The engine exposes
Worker and OffscreenCanvas but does not expose the HTML canvas
`transferControlToOffscreen` operation. Actual `getContext('webgl')`
and `getContext('webgl2')` both return null; the application's actual
PixiJS build explicitly rejects its CanvasRenderer fallback as not
implemented. Do not substitute the passing historical 2048 deployment.

The stronger diagnostic used the actual original keyboard listeners and
saved game, not fabricated board state. On the first process, ArrowLeft
changed the encoded save from 2,170 to 2,455 bytes and its SHA256 from
`2eda64944b994f84f2bee2d5a57ef044c13c787a4d5a234410fddb04686d2890`
to
`0e5a4cea304bc001553777cb386e166b8b61bd63067ec38a1dbd8e700408cc0f`.
A fresh process restored the exact saved value and canvas identity;
ArrowDown changed it again (2,366 bytes). Its canvas remained hidden.
In a separate read-only diagnostic with four actual directional keys,
the visible score also moved from zero to four. These are partial game
model/input observations, not rendered gameplay.

Reproduce (public captures and snapshots are local, ignored files):

```sh
python3 bench/realworld/prepare.py play2048
node bench/realworld/probe.mjs play2048 freeze
node bench/realworld/modern-2048-diagnostic.mjs advance
node bench/realworld/modern-2048-diagnostic.mjs restore
```

## Initial genuine software raster primitive

`assets/software-webgl.js` defines an explicitly experimental
`__stasisCreateSoftwareRasterContext` factory. It is deliberately NOT
loaded by normal guest bootstrap and does not change canvas WebGL feature
detection. Its strict compiler accepts only a complete pass-through
scalar-position-attribute vertex shader and a constant RGBA fragment
shader with explicit floating precision. Shader source is parsed and
validated for this subset; unsupported syntax, sampling and transforms
are refused instead of silently reporting success.

It stores actual buffers, linked program state, attribute fetch state,
viewport, clear color and byte framebuffer in the guest heap. Real edge
functions rasterize triangles at pixel centers using bounded normalized
in-volume coordinates. Raster work is preflighted, buffer reads are
bounded, resources are context-identity checked, and actual RGBA
readback is provided. Bounds: dimensions ≤2,048, framebuffer ≤4 Mi
pixels, 4 MiB aggregate buffer data, 512 resources, 65,536 vertices
and 16 Mi potential fragment tests per draw. General clipping,
perspective, exact top-left ties, line primitives, texture sampling,
standard WebGL error semantics and browser canvas context binding are
not yet implemented. This is an initial primitive, not an API that
should cause an app to believe WebGL is available.

```sh
node --test test/software-webgl-raster.test.mjs
```

The test compiled two genuine different constant-color programs,
rasterized a red triangle, checked actual framebuffer pixels, denied
unsupported GLSL and out-of-bounds fetches and buffer quota, froze to
disk, restored in a new process and drew a second green/blue triangle
without losing the first. Existing browser getContext('webgl') remained
null. This verifies the real snapshot-owned primitive, not Pixi.

## Remaining graphics implementation checklist

- [ ] Host-authorized opt-in and single-context HTMLCanvas/OffscreenCanvas
  lifecycle (resize rules, drawing-buffer ownership, actual pixel copy
  and 2D drawImage interop); do not expose a partial context to apps by
  default. Exact guest fingerprints and Node/Rust resumption.
- [ ] Genuine transferable ownership for OffscreenCanvas and
  transferControlToOffscreen, cross-worker queues and stale-owner
  rejection. Alternatively prove Pixi's actual unmodified main-thread
  fallback first, without injecting renderer options or changing app
  source.
- [ ] Standard WebGL1 resource lifecycle/error semantics, capabilities
  and truthful extension admission, exact clipping/coverage/line work,
  indexed primitives and bounded vertex buffers/VAOs. Start with JS
  Paint's actual pass-through/constant-color shader + triangles and
  line-strip/loop, then actual Pencil mask rendering and restoration.
- [ ] Real constrained shader compiler/interpreter covering Pixi's
  attributes, varyings, uniform vectors/matrices and transformations,
  supported arithmetic, texture sampling, blend/compositing and
  fragment precision. Reject unsupported shaders. Measure actual
  generated source and required variants, not app-specific stubs.
- [ ] Actual texture uploads (pixel views/canvas/text; image decode
  and ImageBitmap paths with explicit captured resources), texture
  sampling, framebuffers, pixel-store, scissor, blending and viewport
  semantics with aggregate memory and execution limits. Pixi 8.11.0's
  actual capture references getExtension/getParameter, textures,
  framebuffers, drawElements, uniform matrices, readPixels,
  vertex arrays and bufferSubData; no generic no-op methods.
- [ ] Test actual Pixi scene rendering from its own assets, score
  and visible tile pixels (canvas must cease opacity-0), directional
  user move, exact bitmap/model after fresh-process restore, and
  further real move with changed pixels and saved game. Verify stable
  real keyboard state, no renderer error or substituted board.
- [ ] Cross-host rendering consistency, multi-session resource caps,
  genuine unsupported-feature errors and full prior application
  regressions. No Hollow integration yet.
