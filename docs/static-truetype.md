# Bounded static TrueType font support

A shared guest FontFace/FontFaceSet implementation now supports a narrow
static, simple-outline SFNT TrueType subset and real canvas advances/outlines.
The parser checks table and glyph bounds, cmap format 4, hmtx, loca, head/hhea,
simple glyf contours/flags/coordinates and resource limits (1 MiB per face,
8 MiB source budget, 64 faces, 1,024 glyphs, 32,768 points). Composite glyphs,
variable fonts, WOFF/WOFF2, CFF, color fonts and unsupported style/weight are
explicitly rejected; there is no system font access, shaping, hinting or
claim of exact browser text bounding boxes/curve antialiasing. URL sources
require same-origin HTTPS, no redirect and the existing policy-authorized
fetch response; the engine does not implement independent font transport.
The same isolated implementation installs in worker without a document.
Main Canvas uses real glyph advances and contours (bounded quadratic
flattening); worker registry owns its independent data. Worker 2D raster surfaces are integrated separately; test the combined build.

The original generated test fixture is an independent one-glyph static
TrueType triangle, with advance 760/1000 em. No external font was bundled.
At 20px it measured 15.2px and painted 56 real pixels. In a new OS process,
it retained the same metrics/pixels and painted a second triangle, totaling
112 pixels; the worker registry also retained its real loaded state and
answered the queued message, with document absent. Invalid WOFF2 was rejected.
This is a tested genuine subset, not general FontFaceSet/event/shaping parity.
The actual 2048 deployment explicitly requests `Rubik-VariableWeight.woff2`
with weight 600, which this subset cannot load. WOFF2 Brotli transforms and
variable glyph instancing remain unimplemented; no forged loaded status.
