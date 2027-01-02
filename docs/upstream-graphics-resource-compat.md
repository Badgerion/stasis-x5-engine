# Actual bounded shader-resource and integer vertex compatibility

The previous audit of exact public Figma prototype renderer glue (decoded
SHA-256 `ed7a69e3f17be2eabd47a49153bf8f0085e727d3e8b0b92026b546f8b70e76de`)
found 12 absent named GLctx functions. The prior state milestone implemented
six. This milestone gives the six remaining direct named calls scoped real
behavior: bindBufferRange, getActiveUniformBlockName, getUniformBlockIndex,
uniformBlockBinding, generateMipmap, and vertexAttribIPointer.
No placeholder responses, no Figma application-source changes, and no
unconditional WebGL/graphics capability advertisement.

## Primary standards and native oracle

Design follows [Khronos WebGL 2.0](https://registry.khronos.org/webgl/specs/latest/2.0/),
[Khronos WebGL 1.0](https://registry.khronos.org/webgl/specs/latest/1.0/) and
[OpenGL ES 3.0.6](https://registry.khronos.org/OpenGL/specs/es/3.0/es_spec_3.0.withchanges.pdf):
actual std140 base alignment, indexed range binding, image levels and LOD
selection, integer vertex fetching, flat interpolation. The shader
interpreter is the existing guest-owned bounded renderer, not a new GPU
service or fake browser compatibility surface.

The independent executable oracle uses real EGL surfaceless context and
native OpenGL ES through system libraries, no downloaded driver or network:
EGL 1.5, OpenGL ES 3.2 Mesa 25.0.7-2+deb13u1, llvmpipe LLVM 19.1.7
256-bit. `test/native-gles-oracle.py` compiles actual GLSL shaders, sets
actual native GPU API state and compares actual framebuffer bytes with the
packaged guest. The strict local test run required the oracle; absent
native libraries/context in another environment can only skip oracle
comparison, never skip the exact package pixel/cold assertions. Oracle
shader/API errors after an actual context was created always fail.

```sh
STASIS_REQUIRE_GLES_ORACLE=1 node --test --test-concurrency=1 \
 test/software-webgl2-resources-resume.test.mjs \
 test/software-webgl2-state-resume.test.mjs \
 test/software-shader-native-raster.test.mjs \
 test/software-shader-raster-inner.test.mjs \
 test/software-shader-stage.test.mjs \
 test/software-webgl2-worker.test.mjs \
 test/software-webgl2.test.mjs
```

## Uniform buffer objects

Source commit `94aa972295eef3babf335febd7c0026ea132a9e2`.

- Parse explicit layout(std140) blocks (with or without instance name)
  of bounded scalar/vector members and column-major mat3. Preserve actual
  linked program blocks, active names and member types, block index/name
  queries, binding assignments, size, active member count and stage reference
  metadata. Match cross-stage declared members/instance layout.
- std140 scalar alignment 4, vec2 8, vec3/4 16; vec3 consumes 12 bytes with
  following scalar packing, mat3 three sixteen-byte column strides. Round
  total structure extent to 16 bytes. Blocks support float and signed/
  unsigned integer scalar/vector members, but no uniform-block arrays,
  nested structures, matrices beyond mat3 or row-major layout.
- 24 actual indexed uniform buffer binding slots, 16-byte offset alignment,
  16 KiB max block size (and existing aggregate guest buffer quotas), real
  buffer allocation/update, range/base binding, indexed queries. Buffer
  object roles prevent index buffers silently becoming other buffer types.
  A draw fetches bytes from the present bound buffer/range each time and
  refuses insufficient/unbound range atomically. No copied constant fake
  uniforms, no hidden application data patch.
- Native fixture links a real std140 block in vertex and fragment:
  vec3 RGB + float alpha packing, vec2 shift and mat3 transform. Oracle and
  guest agree exactly: active block Params, data size80, 4 members, offset
  alignment16, binding3, initial pixel [51,102,153,204], changed raw
  bytes pixel [255,0,0,102]. The restored guest retains exact buffer
  object and offset32/size80, reflects state, checks invalid alignment
  and undersized/unbound draw failures, then reads real changed bytes.

## Actual RGBA8 mipmaps

Source commit `0070a4feb3be5cb7dd375042217a261ce4928503`.

- Texture objects own actual level bytes, charged to existing aggregate
  texture quota. Real level dimensions halve toward 1x1. generateMipmap
  reduces source texels using a deterministic area filter, with actual
  weighted footprints on odd extents. Immutable RGBA8 texStorage2D
  allocates actual level buffers; texSubImage2D edits selected existing
  levels, and bounded explicit definitions after a base level are supported.
- Min/mag filters are distinct; the four mip filters perform actual level
  selection and optional interpolation. Explicit textureLod and direct
  affine varying or uniform coordinate implicit LOD selection are genuine.
  Active texture/sampler options and maximum level are respected. Missing
  required mip data is an incomplete texture (opaque-black sampling as
  specified by WebGL), not fabricated source pixels. WebGL 1 NPOT
  generation rejects; WebGL 2 generation supports bounded odd extents.
- Native oracle and guest exact RGBA8 fixture at LOD1, 1.5, 2:
  [240,0,0,255], [180,60,60,255], [120,120,120,255]. Cold retained original
  chain and old level read; rewritten base plus re-generation yields
  [0,80,160,255]; real immutable three-level allocation and nonbase
  update yields [20,40,60,255]; actual affine implicit minification
  checkerboard yields [100,100,0,255], all equal native oracle.
- Unknown implicit derivatives for computed/local UVs explicitly fail
  when differing min/mag or mip selection needs them. No pretend
  perspective, derivative execution or arbitrary texture formats.
  Framebuffer attachments remain level0. Native fast raster dispatch is
  retained for equal base min/mag filters and old supported shader plans;
  new min/mag/LOD states use real guest portable sampler.

## Integer vertex input and bounded typed GLSL

Source commit `927ab2ccbe368ce3940769f08b473ad1a25e1d2c`.

- vertexAttribIPointer retains actual VAO buffer, size, signed/unsigned
  integer type, stride and byte offset, with alignment/range checks.
  Real DataView reads feed signed Int32Array or unsigned Uint32Array,
  never Float32 conversion; float vs integer and signedness mismatch
  draw fails without modifying pixels. Supports integer BYTE/SHORT/INT
  and corresponding unsigned types. Float pointer fetch retains prior
  semantics and supports signed normalized conversion.
- Bounded GLSL integer scalar/vector, signed and unsigned literals (including
  hexadecimal unsigned), explicit casts, numeric comparisons/arithmetic
  and bitwise operators, explicit attribute layout(location), actual
  int/uint uniforms, std140 integer member decoding and flat varyings.
  Integer varyings require flat interpolation; true triangle provoking
  last vertex selects the value without float interpolation. Existing
  float shaders and native sampler×color optimization retain previous
  exact output; new flat-varying path uses guest raster.
- Native shader fixture intentionally depends on unsigned 0xffffffff
  and signed -16777217 (not preservable as Float32), exact bit mask/XOR,
  location4 unsigned and location5 signed attributes, uint uniform and
  differing per-vertex values. Provoking last vertex yields exact green
  [0,255,0,255]. Cold same canvas/input retained; wrong float pointer
  fails, true integer buffer update yields exact red [255,0,0,255].
  Independent actual Mesa shader produced the same values and locations.

## Verified package scope

Exact base source `f8acffcca11c0cc7471dcdf72269357ad8a4e749` with earlier
graphics-state commits, guest SHA-256
`17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061`,
layout SHA-256
`59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.
Final WebGL2 JS SHA-256
`211f4d6884481ed05a28dbc7faea46ea6300acf105c895d2ef35781330054f89`,
shader stage JS SHA-256
`f9c8006baea1b3dad82acfb3fa50ef1e52575736aadd065673de081cbb494791`.
Three strict native-oracle/cold resource tests and all twelve prior
graphics tests passed, **15/15**, including byte-exact native/fallback
sampler raster and old constant blend/stencil, actual worker OffscreenCanvas
and image transfer. No C kernel or generated Wasm/source modifications.

## Exact observed remaining renderer blockers, not invented requirements

Re-running the original glue AST method-name comparison against this exact
source finds 69/69 direct named GLctx methods now implemented, plus one
dynamic call for which no single static target can be inferred. **Method
name coverage does not mean Figma rendering or full implementation coverage.**

Bounded metadata-only scan of exact original Wasm data section (2,347,178
bytes; original entire module decoded SHA-256
`825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d`)
found 483 printable shader-like segments; 138 contiguous std140 uniform
block declarations, with recognized member counts float498, vec4 195,
vec2 161, mat3 157, int100, no array declarators in those matched blocks.
These observed core types now have genuine std140 layout. This is a
metadata inventory, not a proof that every member declaration/structure
or every actual shader is accepted.

Actual shader-like segments also contain 48 derivative calls (dFdx,
dFdy or fwidth), 70 discard statements, 127 for-loop expressions, 276
struct declarations; common built-ins mix296, smoothstep84, clamp451,
dot401. Current bounded GLSL compiler lacks many of these general
constructs. Complex shader grammar, proper shader discard/derivative/
control flow/vector math, perspective clipping, larger programs,
texture formats, instancing, shader uniform layout combinations and
optional WebGPU remain genuine renderer gaps. These counts do not establish
which constructs execute in this particular original prototype.
Actual imported-memory/legacy-EH Wasm execution and real callbacks,
original legitimate data path, and genuine original rendered pixels are
independent runtime gates. Do not call static method-name coverage
Figma parity. No Hollow changes.

## Actual original Modern2048 post-resource-regression: PASS

Re-ran the exact original public application and cached input described in
[the previous state milestone](upstream-graphics-state-compat.md) with
the final resource/typed shader source. No old snapshots or state were
used. Two separate Node processes, unchanged boot and restore harness,
explicit offline-only local curl refusal. Zero curl invocation and no
outbound communication. Original static assets and two prior captured
GET responses are local inputs; optional external telemetry remains denied.

- Actual original visible ready tick55; 18/18 SVG transfers, genuine native
  102 vertices at 576x576, 302,776 nontransparent pixels, 124 colors.
  The exact initial full framebuffer hash is still
  `e15fd95ec9086fab3911cba272f84d5fe3a5cef42e50a961550dd87190b02d0c`.
  Actual model 2,171 bytes SHA
  `b9e9822c1a0fa4cbca0adf8df6554d9924d87f982d3b0cfdaaf15fb8017b666a`.
- Real ArrowLeft changed model to 2,303 bytes SHA
  `fd7c0c958c9f5ca172e882b104314521e545d65e759bcb66ee824899b3a1830f`,
  framebuffer SHA
  `4ffc48bb6a4268429ad66fcda0728d39a9842fadcabbf3417717c26cbce773ac`,
  with 295 colors plus actual native 138-vertex draw. Advanced snapshot
  8,887,337 bytes SHA
  `37dcf09d5d661cfbeb371978086afa2962221dabfcb042d560fa4d60fd901a46`.
- Cold process verified canvas identity, visible canvas, exact full model
  and bitmap before action. Real ArrowDown changed model to 2,522 bytes SHA
  `c08fa3864b84d88f9034e97de725ee82af48d1849de4fe3db8a741d47c6433ff`,
  bitmap SHA
  `7c90c23bb95414b6f644e426d51da8c6c16257bc9edcb93120f0ae1db83679df`,
  202 observed colors, same actual 302,776 nontransparent pixels and
  original canvas identity. A valid directional move did not happen to
  merge a tile in this randomized run (score unchanged). Continued
  native 138-vertex raster activity, zero worker errors, unhandled
  rejections or new cold resource requests.

Both processes exited zero with
`ACTUAL_RENDERED_GAME_COLD_CONTINUATION_PASS`. This is actual prior
application regression evidence only, not a Figma rendering test.
