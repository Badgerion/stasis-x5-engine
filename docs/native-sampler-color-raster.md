# Bounded native affine sampler-color kernel

The CPU-bound inner raster loop is a native C function inside the guest
Wasm image, not a network service or opaque graphics-provider callback.
The opt-in experimental shader provider must first structurally validate
its complete fragment AST as a monotonic branch over one immutable scalar
varying, selecting a fixed index of the same sampler array in each arm,
and multiplying that sample by one interpolated immutable color varying.
The existing JS vertex interpreter still executes the actual shader and
supplies its real post-vertex screen coordinates and varyings. Native
code receives only a flat little-endian f64 metadata/vertex ABI and
exact ordinary ArrayBuffer bytes from the provider's private state. It
never evaluates shader strings, arbitrary JavaScript or application names.
Only the provider captures the temporary native function; default page
and worker bootstraps remove it, and it is not installed in iframe realms.

The native eligibility envelope retains the existing 2,048 side / 1Mi
pixel framebuffer, 8MiB aggregate texture bytes, 16,384 vertices, 4Mi
candidate-fragment and 16Mi logical-work caps. It charges exactly one unit
for each candidate and the original AST cost for a covered fragment:
indexed sample (4), final vector multiplication (3), and each actually
required ordered threshold comparison (3). The remaining original budget
is supplied after real vertex execution. Coordinates and attributes must
be finite and conservatively bounded; unsupported inputs and active
stencil/depth states fall back to the existing checked JS implementation.
The native routine retains the existing viewport/scissor clipping,
affine barycentric operations in identical arithmetic order, top-left
edge and tolerance rules, nearest and linear normalized texel filtering,
clamp/repeat/mirror wrapping, supported separate blend factors, color mask
and opaque-alpha rules. Byte conversion uses fractional comparison for
JS `Math.round` rather than adding 0.5, preserving near-half ties.

The C bridge accepts only validated ordinary ArrayBuffers, not shared
buffers. It collects array references before obtaining any raw buffer
pointers, performs no JS callbacks during the draw, checks exact lengths,
offsets, texture bounds, feedback/target overlap and all metadata, then
renders into a bounded private temporary pixel buffer. Any validation,
allocation or quota refusal leaves the caller's output unchanged. Only a
complete success publishes target bytes; the provider subsequently commits
its own stage pixel state. This is not full WebGL, arbitrary shader JIT,
or a process-wide CPU/RSS limit.

## Native safety and validation

`guest/tests/sample_color_raster_test.c` independently exercises the C
kernel with actual affine triangle coverage and both sampler branches,
masked/opaque separate alpha blending, malformed lengths/coordinates and
thresholds, target-feedback rejection, and quota refusal after partial
internal work. It verifies the caller's output remains unchanged on every
rejected draw. Both standalone optimized C and UBSan runs passed:

```sh
cc -O2 -ffp-contract=off -fsanitize=undefined \
  guest/tests/sample_color_raster_test.c -lm -o /tmp/stasis-raster-test
/tmp/stasis-raster-test
```

The C guest source was syntax-checked with the canonical WASI clang target
and rebuilt using a private copy of the verified byte-identical nested
Wasm/font archive (SHA-256
`abeb83383864a048dd6f4e5efa802879b26f40c73abd0438fd6e01910f146747`).
The resulting portable guest SHA-256 is
`1843ac9a6db36a7ecc688080448f1bd2697c0c20bdfdc576d626ce40739cff90`.
This native artifact must be paired with the trusted structural JS matcher
and bootstrap deletion, not distributed with an older bootstrap that
leaves the temporary native callback exposed. The linked provider's
36 exact-byte differential states, native path trace, unsupported fallback
and cold second draw are separately tested by its integrated suite. End-to-end
actual Pixi application proof must require real game-state and painted-pixel
changes, not merely a successful native invocation or synthetic pixels.
