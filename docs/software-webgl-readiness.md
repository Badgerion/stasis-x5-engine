
### Sixth-wave native font JSON bridge correctness

The exact combined sixth candidate exposed a real allocator-dependent
boundary bug in the native WOFF2 bridge: valid fixture decoding after
several malformed rejections produced a QuickJS `SyntaxError: unexpected
data at the end` in `<stasis-font-instance>`. The font decoder output
was valid logical JSON, but its Rust boxed slice contained no owned trailing
NUL. QuickJS's JSON tokenizer reads the byte at the logical end and recognizes
EOF only if that byte is NUL. Earlier successful runs had zero-filled
adjacent allocation bytes by accident, not a valid buffer contract.

The native FFI now allocates one owned NUL byte after the returned logical
payload, and the corresponding free routine reconstructs the allocation with
checked logical length + 1. The C bridge checks that sentinel before invoking
the existing QuickJS JSON parser. No JSON syntax or rejection behavior was
relaxed. The Rust ABI unit verifies the logical payload and sentinel separately.
Regression coverage retains the original failing malformed→valid sequence,
repeats it several more times with different allocator history, and the
actual original Rubik URL benchmark rejects malformed fixtures separately in
both page and worker before loading the exact original successful font.

### Actual Excalidraw CSS URL fallback/static WOFF2 scope

The original captured Excalidraw JS `index-9_ZP4zcW.js` (line154:94553)
uses `new FontFace(cssFamily, urls.map(... url(...) format('woff2') ...),
{display:'swap',style:'normal',weight:'400',...descriptors})`. The actual
first family is Cascadia and its three original URL candidates are:

1. `https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/CascadiaCode/CascadiaCode-Regular.woff2`
2. `https://excalidraw.com/fonts/CascadiaCode/CascadiaCode-Regular.woff2`
3. `https://esm.sh/@excalidraw/excalidraw/dist/prod/fonts/CascadiaCode/CascadiaCode-Regular.woff2`

The first two exact public assets were independently captured anonymously:
HTTP 200, `font/woff2`, 65,732 bytes, SHA-256
`5bce041e0fcce617e35efbc335b1372d27a84acb65fb464c65ff80ab3424a885`.
The CDN response explicitly authorizes `Access-Control-Allow-Origin: *`;
the same-origin response authorizes `https://excalidraw.com`. No cookies,
credentials, extra network providers or third fallback transport were used.

The shared guest FontFace parser now handles bounded explicit CSS `url()`
and optional `format()` with sequential comma-separated source fallback
(max eight entries; only HTTPS without credentials/fragment, no local
system fonts, redirects, data URLs, unverified network authority or arbitrary
CSS escapes). Unknown supported-format hints are skipped rather than fetched;
the chosen candidate must decode its actual bytes. Every URL fetch requests
`mode:'cors'`, `credentials:'omit'`, `redirect:'error'`. Existing host
NetworkPolicy decides whether cross-origin access is authorized and verifies
CORS. An unapproved cross-origin URL never reaches host transport; explicit
authorized denial advances to the next candidate. Failed source attempts
remain charged to the bounded source budget.

The actual original Cascadia is static SFNT TrueType WOFF2, weight400:
1,587 glyphs, independent FontTools source outline count 43,887, maximum144
points per original glyph. Native same-source extraction produces 56,603
actual emitted outline points (including explicit implied quadratic segments),
1,189,157 JSON bytes, no variable axis, unitsPerEm2048 and monospace advance
1200 verified against independent FontTools for the actual fixture text.
The native static-only glyph limit is separately bounded at 2,048; variable
font ceiling remains 1,024, and all previous point (65,536/face and 262,144
per realm), component graph/work/depth, input, SFNT/decompression and JSON
limits remain unchanged. Static real FontFace weight must match OS/2 and
italic styles remain explicitly unsupported.

Reproduction from the exact authorized captures, with the independent
FontTools oracle loaded only as expected metric values:

```sh
node bench/realworld/excalidraw-cascadia-font.mjs roundtrip
```

The first rebuilt guest verified `EXCALIDRAW_CASCADIA_NATIVE_STATIC_COLD_PASS`:
an exact raw CDN response succeeds under anonymous CORS authorization; a
second instance through the same CSS list sees an explicit host denial of
the CDN and then successfully loads the separately captured same-origin
raw local fallback (identical font hash). No third candidate is requested.
Actual glyph rendering at 32px: "Canvas" width112.5px, 769 painted pixels,
RGBA SHA256 `8d67a83f861bc954a0c221f49b3cc7b1bb555676f08b48a1a4bda444ed7ccb69`
is unchanged in a new OS process. A new "Excalidraw" rendering measures
187.5px, paints 1,385 pixels, SHA256
`d3243e8dc62fc8146a8fa35d90e5de89edd788e6f2daefeab54bda7c00b7f4c4`.
Snapshot 4,680,000 bytes, zero restore requests. Actual original raw
variable Rubik page/worker malformed→valid cold gate also still passed with
its prior pixel hashes and zero restore requests.

All six focused font tests passed, including the exact source-list syntax
checks, explicit CORS success/fallback and unapproved origin suppression,
native static WOFF2 fixture rendering, separate static 2,049-glyph rejection,
variable fixture and repeated native malformed→valid regression. Independent
same-source native Rust tests passed 4/4. The captured original font files
and headers stay local and are not committed. The complete deployed
Excalidraw application interaction is a separate gate; this proves its
actual first original Cascadia source-list/font-format blocker.

Final independent package-clean rebuild of this source, including strict
native style and guest URL authority checks: guest WASM SHA256
`cf7f5c1fe7aab97880ebfd3510b68d1488c9394a4633129ee1a4d69e4fe34e62`.
The exact clean artifact passed 11/11 font+Canvas regression tests and
`EXCALIDRAW_CASCADIA_NATIVE_STATIC_COLD_PASS` with identical pixel hashes and
metrics above, 4,683,479-byte snapshot and zero restore requests. Its
prior `RUBIK_NATIVE_WOFF2_COLD_PASS` also retained both realm malformed
rejection counts and exact previous original raw variable-font pixel hashes,
4,899,727-byte snapshot and zero restore requests. No protected downloaded
font bytes are shipped; each original capture remains locally verified.
