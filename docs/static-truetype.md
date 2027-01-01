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


## Explicit trusted normalization of deployed Rubik WOFF2

The deployed source `https://play2048.co/Rubik-VariableWeight.woff2` was
captured anonymously and directly from its public same-origin asset. It
returned HTTP 200 `font/woff2` with 76,868 bytes, SHA-256
`db82ea6d8b5cd9fbca37666ef84bf695255c20b3add8506a549e69fafd580558`.
The original name table identifies Rubik and SIL Open Font License 1.1.
It has 773 glyphs and one genuine variable axis `wght` 300–900.

The explicit *offline trusted host* converter uses FontTools 4.57.0 and
Brotli 1.1.0. It checks exact original hash and bounds before decompression,
uses an isolated resource-bounded process (512 MiB memory, 30 CPU seconds),
instantiates the genuine selected variable axis at weight 600, and
decomposes the instance's actual composite outlines via FontTools. No
external source/decoder network is used by that process. The normalized
static instance retains actual glyph contours and hmtx advances:
171,608 bytes SHA-256
`dc439d4071b01884a72c6045e245e2a8b5a0e95af8cf355835fa51b1b35fc70b`,
773 glyphs, 38,379 outline points, 336 decomposed composites, 1000 units/em.
The original WOFF2 and normalized original font bytes remain *local capture
artifacts*, not bundled in the repository.

`verifyNormalizedFontCapture` validates exact HTTPS source URL, original
and normalized SHA-256 and size, static SFNT directory/weight, and absence
of unresolved variable tables. The trusted operator identifies the original
verified capture and selects the weight; the byte hashes bind the manifest
to those artifacts but cannot independently attest the converter's math.
`installNormalizedFontCapture` is an explicit Node embedding operation that
loads the verified normalized instance using a binary `FontFace` with the
exact declared static weight (OS/2 weight also checked by the guest parser).
It does not modify fetch, override the WOFF2 URL, alter application code or
enable a native WOFF2 decoder. The main and worker registry both support
static instances of numeric weight 100–900 with exact matching. Native
WOFF2, arbitrary variable axes, composite parsing in guest, shaping,
hinting, and exact browser font raster parity remain unsupported.

Reproduce the actual public original capture with the approved original file
already stored locally, using a Python environment with FontTools and Brotli:

```sh
/usr/bin/python3 bench/realworld/normalize-woff2-font.py \
  realworld-results/fonts/rubik.woff2 realworld-results/fonts/rubik-600.ttf \
  --url https://play2048.co/Rubik-VariableWeight.woff2 \
  --sha256 db82ea6d8b5cd9fbca37666ef84bf695255c20b3add8506a549e69fafd580558 \
  --weight 600
node bench/realworld/rubik-font-instance.mjs roundtrip
```

A real first proof used actual normalized Rubik glyphs at 48px: "2048"
width 126.48px and 2,209 painted pixels, exact RGBA SHA-256
`50d0b4902ee5f9240cffddaec1557222ce8fc8ae2d7363032dc11ecf639d883d`
survived a fresh process. A further "8192" drawing measured 115.584px and
painted 1,963 pixels, SHA-256
`944bbb885b1b1e13404a3343a4df323762ed401cf72c87eef9660d1db221b31d`.
Snapshot 2,310,644 bytes. The repeatable gate also transfers only the explicit
verified normalized font bytes to an isolated diagnostic worker and compares
its real advances on resumed messages. Test fixtures are separately generated
original variable triangle font data (not Rubik or another bundled font).
`node --test test/fonts-resume.test.mjs` additionally checks source/instance
tamper, wrong weight, raw WOFF2 refusal and changed real selected weight.

Per-realm font storage also caps retained outline points at 262,144.


## Portable native WOFF2 single-axis variable TrueType gate

The explicit host normalization proof above remains a reference/oracle, but
native guest support now exists for the **bounded single-weight-axis WOFF2
TrueType subset**. It is implemented in the actual guest WASM, not by
substituting normalized font bytes or invoking a host tool at runtime.

Pinned, official crates.io dependencies are wuff 0.2.10 (pure Rust WOFF2
decoder), ttf-parser 0.25.1 (HarfBuzz variable glyph outlines/metrics), and
brotli-decompressor 4.0.3. The lockfile includes official registry checksums
and third-party notices. A custom bounded in-memory Brotli closure prevents
unbounded decoded output; before native reconstruction the WOFF2 table
directory, transformed glyph counts/contours/points and source/output sizes
are preflighted. Reconstructed glyf/loca composite graph bounds prohibit
cycles and exponential expanded component work before outline extraction.
The guest only accepts TrueType with one actual `wght` axis, integer weights
100–900 within that axis, input ≤1 MiB, SFNT/decompressed/output data ≤4 MiB,
1,024 glyphs, 512 points per emitted glyph, 65,536 points per face and 8,192
BMP cmap entries. Existing aggregate registry quotas also apply. No host
font access, font collection, CFF, color glyph or arbitrary variable-axis
support, shaping, hinting or exact browser text metrics is claimed.
The native bridge returns only bounded data and removes its capability
from the author-visible global in page, worker and frame bootstraps.

Reproduce with the **original** previously authorized Rubik WOFF2 capture
and its independently generated weight600 oracle metrics manifest from the
prior explicit normalization benchmark:

```sh
node bench/realworld/rubik-native-font.mjs roundtrip
```

Result **RUBIK_NATIVE_WOFF2_COLD_PASS** in a rebuilt guest, SHA-256
`df203da31984a83eb1c892eb708d7932415bf3536b04405a80714d080fa63ac4`.
The normal URL FontFace fetch was exercised in both the main page and
genuine isolated worker using the exact original captured WOFF2 bytes, and
nothing else. The independent FontTools oracle was used *only* for expected
advances; its static bytes were not supplied to the native gate.
The portable extractor produced 773 glyphs, 50,777 emitted outline points
(including explicit quadratic/closing points) and exact original weight600
digit advances independently measured by FontTools:
668,479,634,644,667,632,638,558,666,629.

The real main glyphs "2048" at 48px measure 126.48px and paint 2,208 pixels
with RGBA SHA-256
`27e0f76b41511dc8cc08fcdcbe11e14ec66afa23d950d1502855283beb707e90`.
A fresh separate process restores that exact bitmap and loaded face, and
resumes an already queued worker message. Main "8192" then measures
115.584px, paints 1,963 pixels and changes RGBA SHA-256 to
`5092bb204dd5f49c3cf6c530a3479f2aa64a810c26ad6d1aa478615ccc7355c0`.
Worker retains independent loaded weight600 face, no document, and its
actual advance changes 126.48→115.584. Snapshot 4,736,729 bytes; zero
post-restore font network requests. Native source glyphs retain fractional
variable outlines, so the raster differs slightly from the integer-rounded
offline static reference.

Three focused font tests pass: original static font cold resumption,
explicit normalized versus native original variable fixture real weight
metrics/pixels and hash validation, plus bounded malformed WOFF2 rejection
without poisoning the guest and subsequent valid load. The native portable
gate closes the original Rubik normal-weight source decode/instance
blocker, not the complete deployed game rendering gate.


Actual unchanged application follow-up:
`node bench/realworld/pixi-startup-diagnostic.mjs --experimental-webgl1 --captured-rubik`
used the exact authorized original raw font response from the local cache
for the real Pixi worker and the separate diagnostic worker (two 76,868-byte
worker font requests). The earlier font-format worker error disappeared.
The original application emits its real broker listening event, calls
`getImageBitmapForSVGResource` 18 times, and responds to `destroy`.
It still has no successful `init` transfer, and the canvas remains hidden
at 300×150. The next gates are actual SVG/ImageBitmap decode and transfer,
OffscreenCanvas ownership/placeholder propagation, then complete Pixi
shader/texture renderer. Do not claim actual visual gameplay from these
partial startup observations.

Combined native-font regression suite passed 29/29 across previous Canvas,
font (static/variable), worker/Intl and opt-in software WebGL tests.
