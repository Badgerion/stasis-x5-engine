# Original Excalidraw font registry and rectangle cold-resumption gate

Runtime baseline: exact eighth `6c6e9032`, guest WASM SHA-256
`cf7f5c1fe7aab97880ebfd3510b68d1488c9394a4633129ee1a4d69e4fe34e62`,
package's portable layout WASM
`6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278`.
The original application capture is the same public Excalidraw deploy as the
prior sixth rectangle proof, main script `index-9_ZP4zcW.js`; app sources
unaltered. No native layout helper, ambient network or live module fallback
was used. The original ordinary wall-clock and rectangle pointer interactions
are retained.

## Observed actual registry blocker and narrow correction

On immutable eighth, the actual Excalidraw initialization created 64
**unloaded** faces. Its 65th real declaration (a Xiaolai weight400 subset)
threw `QuotaExceededError: Font registry capacity exceeded` at the
original registry `installFontFaces` path. The captured application has 230
distinct font source assets (209 Xiaolai subsets), not 230 downloaded
fonts. The first Cascadia declaration was already valid and registered
unloaded; the constructor failure stopped the app's font-load phase.
This is an observed real capacity gate, not a speculative browser API.

The JS-only fix separates bounded declaration and execution authority:
256 attempted face declarations per isolated realm (including failed
declarations), 256 KiB cumulative canonical retained UTF-8 URL/hint
descriptor text, and 64 actual load attempts **charged before network or
font decoding**, including failed attempts. Repeated load on a face returns
its existing promise, not another attempt. Binary sources retain the
existing source-byte caps. All prior byte, native glyph, point, decoder
output, composite graph/work and coordinate caps remain unchanged; no
additional transport capability.

Nine font tests passed, including 255 valid declarations and one rejected
declaration exhausting the 256 declaration ceiling, descriptor cap even
with page TextEncoder overridden, 64 actual failed font fetch attempts and
a 65th still denied after a fresh restore without any network request,
plus actual static/variable rendering and malformed-input recovery.

## Exact anonymous original source policy

The prior authorized captured same-origin public helper
`bundler-helpers-CEDABylm.js` (1,297 bytes, SHA-256
`bd78d1a620bf1b04c63628f59dbd6c934dd2212cc5afef002e1452cc35b577d4`)
was served unchanged. The original font list itself is constructed by the
unaltered application; the benchmark only records forwarded constructor
outcomes and actual attached FontFace statuses.

The exact previously verified Cascadia CDN/local source pair is authorized
for anonymous CORS under the declared NetworkPolicy only. Root scope then
explicitly authorized exactly seven default Excalifont subsets independently
observed in real app requests. Each was fetched directly once anonymously
with no redirects or credentials, returned HTTP 200 `font/woff2`,
`Access-Control-Allow-Origin: *`, and passed exact SHA-256/source format
inspection. All are static glyf TrueType weight400, BMP cmap; counts 4–217
glyphs per face, 64,768 source bytes total, all below existing native limits.
The exact seven URL→hash bindings are fixed in the opt-in captured-only
benchmark; local capture manifests and original public font bytes are not
shipped in the repo. No other default font source is auto-authorized;
no replacement captures or normalized WOFF2 bytes were substituted.

The actual original app itself initiated its 7 default Excalifont loads.
Cascadia is not used by rectangle drawing, so the probe transparently
invokes the ordinary `document.fonts.load('400 16px Cascadia')` API on
the **original already registered application face** to prove its
real native load. It makes the exact original first CDN request with omit
credentials; it is not an app-automatic Cascadia request, source patch,
fake FontFace, or renderer substitution. The loaded original glyph advances
measure "Canvas" at 32px = 112.5px.

## Strict actual result

With only Cascadia authorizations and the declaration fix, actual 230/230
faces installed, no constructor failure/unhandled rejection, original first
Cascadia loaded and original rectangle scene 0→1→2 with exact post-restore
bitmap identity. The seven default Excalifont errors in that narrower run
were observed host-denied dependencies, not unsupported font format claims.

With the seven exact authorized original default captures additionally
provided, the corrected real app installed all 230 original font faces;
all seven actual Excalifont subsets and original Cascadia loaded, and no
font errors or unhandled rejections remained. The only observed warning
log is the previously intentionally blocked unrelated analytics module.

`EXCALIDRAW_ORIGINAL_FONT_AND_RECTANGLE_COLD_PASS`:

- Actual toolbar rectangle selection plus real pointer input changes scene
  from zero to one rectangle, painted canvas hash 3165238710.
- Fresh OS process restore preserves that exact image, scene, original
  canvas object and original registered Cascadia FontFace identity.
- Further real second rectangle interaction changes scene to two and
  painted hash 3007576677.
- 11,337,600-byte snapshot; observed restore 1.269 seconds.
- No restore network requests; all seven original Excalifont faces and
  original Cascadia still loaded; 230 registered faces; zero unhandled
  rejections and failed checkpoint/script steps.
- In an additional independent diagnostic process restoring the first
  scene, an unattached scratch Canvas uses the actual loaded Excalifont
  Latin face: "Canvas" at 32px width 108px (independent FontTools exact
  advance oracle 629+576+526+525+576+543, units/em1000), 626 painted
  pixels; no module requests. It does not alter or substitute the real scene.

The strict verifier checks actual object identities, exact scene/pixel state,
actual eight-source request set and no restore requests/rejections. Generic
FEATURE_PASS alone is not used as font certification.

Reproduce against the matching original preserved capture and authorized
local font bytes/manifest:

```sh
node bench/realworld/probe.mjs excalidraw freeze --captured-cascadia --captured-excalifont
node bench/realworld/probe.mjs excalidraw restore --captured-cascadia --captured-excalifont
node bench/realworld/excalidraw-captured-font-proof.mjs
```

This is the actual original Excalidraw rectangle and default font gate,
not browser-wide font selection, shaping, script coverage, all source
formats or general drawing-app parity.
