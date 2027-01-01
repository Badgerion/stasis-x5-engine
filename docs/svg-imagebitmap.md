# Inert SVG data images and transferable ImageBitmap (bounded software checkpoint)

The deployed modern 2048 resource pipeline calls the original
`new Image()` / `onload` for URL-encoded SVG data resources, creates a
real ImageBitmap (often with explicit resize dimensions), clones that
bitmap for a resource RPC, then transfers it to the renderer worker.
Its 18 original resource images are not simple rectangles: the
captured Figma exports include local gradient definitions, rounded
rectangles, paths, and multi-stage shadow filters.

The decoder accepts a bounded, inert XML subtree, no script, DTD,
entity, external URL, event attributes, arbitrary CSS, foreign content,
font/image loads, or network. The original data URI is decoded in the
guest and its real bitmap stays in the guest. Unsupported markup fails
with an image error, rather than producing an empty successful image.
The existing host-only captured HTTPS PNG store remains unchanged:
only authorized metadata reaches the guest for that separate provider.

Supported SVG subset:

- Absolute numeric width/height, same-aspect-ratio viewBox, groups,
  rectangle and rounded rectangle, path commands M/L/H/V/C/Q/Z,
  solid colors, even-odd/nonzero fills, and bounded strokes.
- Local user-space linear gradients, bounded stops, opacity, sRGB
  colors and Display-P3 to clipped sRGB conversion.
- Local user-space sRGB filter regions, flood, matrix color transforms,
  offsets, alpha-mask Gaussian approximation via three separable box
  passes, alpha-mask erosion, normal blending and supported
  Porter-Duff/arithmetic components. Actual effect layers are
  calculated and composited; no filter is silently stripped.
- Unsupported general SVG transforms, text, clip paths, masks,
  patterns, other filters, non-alpha blur, edge antialiasing, exact
  GPU Gaussian kernels/subpixel offsets, and full color/paint
  conformance remain outside this subset. Pixel-level browser parity
  is not asserted.

Bounds: 128 KiB decoded source, 256 elements, depth 16, ≤1024²
source pixels, ≤40 filter primitives, bounded aggregate per-image
pixel work and retained filter data, 32 MiB of live decoded SVG image
rasters per realm, and the existing guest memory and message quotas.
Resource load is asynchronous and tied to the exact image source
revision; changing/removing an image cancels stale completion.

ImageBitmap is a genuine realm-local branded object, not a canvas
stub. It snapshots actual RGBA from a supported loaded image,
Canvas2D/OffscreenCanvas, ImageData, or another bitmap. Resize and
crop operate on the real pixel data, with nearest or bilinear
premultiplied sampling. Unsupported quality/orientation/color options
are refused rather than claiming full decoding conformance. ImageBitmap
can be cloned or transferred in the existing structured-clone codec;
a true native transferred ArrayBuffer detaches only after admission,
and the old bitmap becomes closed (zero dimensions, unusable as a
source). Receiving ImageBitmap identity is preserved for repeated
references. Its pixels and drawing operations survive guest snapshots.
Per-bitmap cap is 1 Mi pixels; aggregate guest and message budgets
still apply. Blob decoding, arbitrary PNG/JPEG image decode in the
guest, ImageBitmapRenderingContext, transferToImageBitmap, GPU texture
upload, WebGL2 and modern Pixi rendering remain separate work.

## Actual resource verification

Use the original captured public deployment module files (locally
ignored, not copied into the repository):

```sh
node bench/realworld/pixi-svg-bitmap-diagnostic.mjs 4 6 14 17
node bench/realworld/pixi-svg-bitmap-transfer.mjs 4
node --test test/image-bitmap-resume.test.mjs
```

The original 144×144 resource at index 4 (data URI SHA256
`72e7affc8e8543f3585da33321193c2b8da402ad9784ce669b9f7e6fc69ce64d`)
produced 14,124 painted pixels, including 1,708 translucent pixels,
and RGBA FNV hash 2698644309. The original gradient resource 6 (14,124
painted pixels), morphology and multiple-gradient resource 14 (19,396
painted pixels), and evenodd path resource 17 (20,404 painted pixels)
also decoded the unchanged SVG with actual filter results. A 576×576
multi-filter gradient resource decoded 302,776 painted pixels,
61,128 translucent, but took roughly 61 seconds under concurrent
workload. A second actual 108×108 resource produced 11,580 painted pixels. The full ordered 18-resource diagnostic timed out at 180 seconds while decoding the next 576×576 resource; the six identified original resources passed independently. This is functional subset support, not complete asset-set certification or production rendering latency.

The original resource transfer diagnostic used the unchanged index 4
SVG, regular Image/onload/createImageBitmap resize, a real native
worker message including ImageBitmap and transferable OffscreenCanvas,
and a focused test worker drawing the bitmap. It froze while the
transfer was queued (1,324,332-byte snapshot), restored in a new
process and rendered the exact 2698644309 hash/14,124 painted pixels
to the original HTML placeholder. Another fresh process preserved
the original pixels and drew the same image at a second position
with the same actual worker context. This is a strict original
resource and graphics transfer checkpoint; the test worker is not
the deployed Pixi renderer and no visible 2048 gameplay is claimed.
