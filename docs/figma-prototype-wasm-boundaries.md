# Original Figma prototype: static WebAssembly resource and compatibility boundaries

Following the genuine stage-two WebSocket startup improvement (`2b04964`), the original public prototype still has one script error (`prototype_app`, index 43, `not a function`) and does not render the design. Separate observed runtime logs reported failure to fetch/compile `compiled_wasm.wasm`. This diagnostic classifies the latter independently and identifies concrete binary-resource and nested-Wasm compatibility requirements. It does **not** presume that supplying this one asset resolves the script-43 error or implements Figma.

## Actual request and bounded public capture

On exact stage two (stage-one guest WASM SHA256 `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b` plus resumable WebSocket), the optional pass-through trace observed the original inline app's actual `fetch` argument. The URL is an exact literal in the captured original `Fig.prototypeLibURLs` mapping:

`https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.wasm`

This is a plainly public hashed static artifact URL, without query values, session/document identifiers or credentials. The trace returns the original fetch outcome unchanged (denied by existing guest transport); no guest socket or network operation is forwarded. It records only an exact literal static candidate, not arbitrary requested URLs. All 12 original executable gate/inline scripts completed OK in the deliberately inline-only probe; this includes original WebSocket script index 6. The two actual socket attempts remained denied by the empty trusted allowlist. The full later application-script trace is a separate replay, not completed by this inline-only gate.

One separate anonymous host HEAD and one bounded non-redirecting anonymous GET of the exact above observed static URL returned HTTP200 with `Content-Type: application/wasm`, `Content-Encoding: gzip`, `Content-Length: 8541395`, `Cache-Control: max-age=31536000`. No cookies, authentication, session paths, redirects, private document fetches, other binary variants, or external socket traffic were attempted. The captured original bytes are local ignored files, not redistributed in this repo.

| Extent | Bytes | SHA-256 |
|---|---:|---|
| Gzip wire | 8,541,395 | `2613adbd2144e2b99ec9ad4544672bfdc807da86a30413e623f1e23a58ba4642` |
| Decoded module | 30,411,604 | `825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d` |

The host cap was 16 MiB wire and 64 MiB decoded bytes; decompression stopped at the decoded cap rather than trusting the compressed length. Original Wasm magic/version and hashes were checked. The inspection is metadata-only, not module validation, execution, graphics rendering or a claim of support for its instructions.

```sh
# Existing bounded public HTML/JS/CSS capture used by the exact stage-two boot:
python3 bench/realworld/figma-prototype-prepare.py
STASIS_FIGMA_WS_DIAGNOSTIC=1 STASIS_FIGMA_TRACE_ACTUAL=1 STASIS_FIGMA_INLINE_ONLY=1 timeout 90s node bench/realworld/figma-prototype-boot.mjs
# Inspect existing pinned local bytes; if absent, --capture requires the actual trace and original HTML.
python3 bench/realworld/figma-prototype-wasm-inspect.py --capture
# Full pass-through classic error stack diagnostic (expensive); rerun once parser optimization is available:
STASIS_FIGMA_WS_DIAGNOSTIC=1 STASIS_FIGMA_TRACE_ACTUAL=1 timeout 240s node bench/realworld/figma-prototype-boot.mjs
```

The optional classic stack wrapper delegates to the same original evaluator and rethrows the exact error while safely redacting URLs. The optimized-parser isolated replay completed all 49 scripts (48 successful) with script 35 taking 26.0 s under concurrent load. The original stage-two stack is now resolved: webpack module 14680 at static asset `88922-88ef7377bb853d50.min.js:191:121188` points precisely to `new Intl.Collator("en", {numeric: true, sensitivity: "base"})`. An isolated guest call confirms the constructor is absent and throws the same TypeError. This is a genuine Intl prerequisite, independent of the denied renderer fetch. The exact local parser-plus-WebSocket source was 9c7e6056644526a415ccc0ec593cb2811059aa92 with guest SHA-256 17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061. Two attempted sockets remain explicitly denied; the page has 335 nodes and zero canvases. No Figma rendering pass is claimed.

## Binary structural observations

A bounded section parser inspected the original static module without executing it. The maintained WASI SDK LLVM objdump `-h` independently agrees with its section layout. No code feature support is inferred merely from its Wasm magic or numeric type signatures.

| Structural property | Observed |
|---|---:|
| Total imports | 820 (819 functions, one imported memory) |
| Total exports | 2,921 (2,920 functions, one table) |
| Defined functions / code bodies | 31,919 |
| Function types | 517; numeric i32/i64/f32/f64 signatures, max 47 parameters, 1 result |
| Explicit local declarations | total 168,271; max 798 per body, max 4 groups, numeric local types; largest function body 310,535 bytes |
| Defined globals | 2 |
| Code payload | 27,192,525 B |
| Data segments | 4,417; data payload 2,347,178 B |
| Defined memory | none |
| Imported memory | memory32, non-shared, minimum 256 pages (16 MiB), maximum 65,536 pages (declared 4 GiB ceiling) |
| Exported memory | none |
| Defined funcref table | fixed minimum=maximum 19,767 entries |
| Start function | present |
| `target_features` custom section | absent; instruction features unverified |

The declared maximum 4 GiB is **not** proof that the application presently allocates or needs 4 GiB. The initial 16 MiB and actual growth must be measured separately and enforced by an explicit bounded nested memory policy.

## Concrete generic blockers in current stage-two runtime

1. The current trusted Fetch host response limit in `src/network.js` and guest response decoding in `assets/network.js` is 4 MiB. Both the compressed 8.54 MB and decoded 30.41 MB artifact exceed it. The existing `compileStreaming` path buffers an entire successful `Response` and is not true chunked module compilation. A narrowly authorized binary-resource transfer path should avoid gigantic JSON byte arrays and repeated copies, validate exact artifact/hash/size and enforce resource/capture/decode budgets; use the existing direct module transport design where applicable. Do not globally remove response caps or enable arbitrary binary capture.
2. `guest/nested-wasm/src/lib.rs` currently rejects modules above **2 MiB**, imports beyond **128** and exports beyond **1,024**; the actual 30.4 MB artifact and 820/2,921 counts exceed all three. This is independent of network authorization. Rework admission, aggregate native compiled-memory reservation and bounded metadata accounting; measure interpreter compilation and checkpoint cost rather than blindly increasing these limits.
3. The JS `WebAssembly.Memory` adapter is only an internally exported-instance memory wrapper, and the Wasmi linker accepts only numeric function imports. This module instead **requires an imported memory and exports no memory**. A real owner-aware guest `WebAssembly.Memory` constructor, imported-memory linking, backing-store ownership/identity, buffer/detachment/growth semantics and cross-checkpoint resource safety are needed. The existing exported-memory adapter cannot fake this.
4. Native Wasmi store `table_elements(16384)` and its separate function-reference registry bound of 16,384 must be reviewed for the actual fixed funcref table of 19,767 entries. Simply returning dummy functions or claiming full indirect-call support is not a solution.
5. Real startup invokes the start function, many data segments and application-specific JS imports; bounded nested fuel/time/memory policy and native Wasmi features must be verified on the original module. Metadata numeric function signatures do not prove Emscripten integration or graphics operation.

These are explicit generic engineering prerequisites exposed by the actual renderer artifact. A real next test, after implementation and independent small conformance tests, is exact authorized binary loading, real original Wasm compilation and actual imported memory linking under bounded policies; only then evaluate original prototype rendered pixels, real interaction and cold continuation. No Figma rendering, nested compile/instantiate or editing checklist gate is checked by this report.
