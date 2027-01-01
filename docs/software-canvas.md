# Resumable Canvas 2D

The guest has an actual bounded software rasterizer, not a canvas-shaped no-op. A canvas surface is an RGBA byte buffer in the QuickJS/WASM heap. Its context, styles and gradients, current path, affine transform, drawing-state stack, clip masks and application closures are guest objects and consequently preserve identity and data across a full engine snapshot. There are no external bitmap or GPU handles.

## Implemented

- DOM `HTMLCanvasElement` identity and native replaced-element layout sizing from width and height attributes, stable `getContext("2d")`, default 300 × 150 bitmap, and state/pixel reset on dimension writes. Native layout CSS sizing does not resize the drawing buffer.
- Real 8-bit sRGB pixels, opaque or transparent canvases, ImageData creation, readback, direct writeback and dirty rectangle, fill/clear/stroke rectangles, clipping, affine transforms, paths, lines, flattened cubic/quadratic curves, arcs, ellipses and numeric rounded rectangles. Scanline rasterization supports nonzero and even-odd fill; stroke outlines include line caps, joins and line dash patterns. Coverage is at pixel centers, not a browser-quality antialiaser.
- Solid color parsing (hex, common named colors, RGB(A), HSL(A)), linear/radial gradients, canvas-source patterns, globalAlpha and standard Porter-Duff compositing operators. Canvas/OffscreenCanvas drawing sources and scaled nearest-neighbor or bilinear sampling are actual pixel operations; decoded images/video are not yet supported.
- A basic deterministic 5×7 ASCII bitmap text font, with visible replacement glyph for unsupported characters, approximate measurement/alignment/baselines and rendered fills/outlines. This is consciously not browser system-font shaping, kerning, complex scripts or exact glyph metrics.
- A bounded 2D DOMMatrix, Path2D construction/clone/addPath and SVG path string subset (M/L/H/V/C/Q/Z); unsupported SVG commands throw rather than silently draw incorrectly.
- Valid RGBA PNG export using stored DEFLATE blocks, CRC32 and Adler32. The test independently inflates and checksum-validates bytes. Unsupported requested MIME types fall back to PNG; zero-size canvas produces `data:,`. Where the actual Blob API is installed, toBlob and OffscreenCanvas.convertToBlob deliver real PNG bytes.
- Standalone software OffscreenCanvas, without canvas transferControlToOffscreen, ImageBitmap transfer or worker ownership transfer.

## Bounded resource model

Each bitmap is limited to 4,096 px per side and 8,388,608 pixels (32 MiB RGBA); allocation is lazy until a context or pixel readback is requested. The rasterizer limits path points, transformed coordinates, scanline/edge work, line-dash subdivisions, state stack and clip masks. PNG export is separately limited to 2,097,152 pixels. Quota violations throw explicit DOMException errors. The existing WASM stack/time/memory guards remain the outer safety boundary. Arbitrarily many retained canvas arrays still consume ordinary guest heap; aggregate per-tab resource limits are the responsibility of the embedding runtime.

This is not WebGL, WebGPU, hardware accelerated graphics, a compositor, browser-exact antialiasing, full CSS color management, shadows/filters, decoded image sources or a replacement for native text shaping. Unsupported WebGL/bitmap contexts return null. Canvas pixel content is available via ImageData and PNG; the native layout box is not itself a painted screenshot.

## Verification

`test/canvas-resume.test.mjs` exercises intrinsic DOM geometry, context identity and dimension resets, pixel blending and transparent clear, ImageData with clipping/transform ignored, path holes, strokes, clipped transformed arcs, gradient colors, scaled source bitmap, actual text pixels, PNG bytes and fresh OS process restore. The fresh process preserves the pre-existing context object, red bitmap, current path, transform and clip; an original closure paints blue within the saved clip, after which restoring saved state permits further drawing. A real Blob callback test runs when the Blob API is in the bootstrap.

The actual deployed Breakout game is a separately tested workload; passing it means game code, input state, animation callbacks and real canvas bitmap continue after process teardown, not simply that a canvas element survives.
