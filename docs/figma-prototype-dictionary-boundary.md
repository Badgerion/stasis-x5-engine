# Actual Figma prototype's public localization resource

This is an incremental diagnostic on the original captured anonymous official prototype, after the real ICU4X collation/Console/mixed timestamp fixes made all 49 captured main scripts execute. No external authenticated or session traffic is enabled and no Figma editing occurs.

## Exact immutable resource evidence

The original static application module 82806 requests an English dictionary by reading the original document's `<link id="englishDictionaryUrl">` href for its `web_english` dictionary. The original captured HTML contains the following exact public asset (HTML slash entities decoded), with no query or fragment:

`https://www.figma.com/webpack-artifacts/assets/prototype_app-ce236c81f5c12ed7.min.en.json`

One anonymous HEAD and one bounded GET, without cookies/authorization and without following redirects, independently returned HTTP 200, application/json; charset=utf-8, gzip, Cache-Control max-age=31536000. The wire response was 514,496 bytes, SHA-256 dbd6d373b6e931e8e80188dc031070a586005c4f6c8fd4b50eef79bbbafc24f1. Bounded gzip decoding (4 MiB maximum) yielded 2,687,443 bytes, SHA-256 5cdda81b0a419bb81a17b20d1be26e23bcbf7237343d3d64376fa0b595a996ad. JSON validation found a real object with 27,390 top-level entries; no application data or asset content is committed. No additional external resource was fetched in this diagnostic.

The optional harness replay gate `STASIS_FIGMA_DICTIONARY_REPLAY=1` requires redacted actual-stack mode and the exact original document literal and digest. It verifies the ignored decoded capture's length and SHA-256, then supplies only that exact original GET through the existing trusted `completeNetwork` API. The original captured response's actual content type and cache control are preserved; the decoded body matches the exact captured bytes. At most three identical local completions may occur (no live retry traffic). All other requests and sockets remain denied. The harness only exports exact original literal static glue URLs or strict immutable hashed webpack JS-shaped URLs for diagnosis; requests with query/fragment/session data remain redacted. No unapproved resource is fetched or served.

Run after supplying the separately captured ignored manifest, decoded resource and actual release artifact:

```sh
STASIS_FIGMA_WS_DIAGNOSTIC=1 STASIS_FIGMA_TRACE_ACTUAL=1 STASIS_FIGMA_DICTIONARY_REPLAY=1 \
  timeout 240s node bench/realworld/figma-prototype-boot.mjs
```

## Actual guest result

On isolated guest SHA-256 a823c57e564ddaedae01b169195d754476f161918ad6cad1decbdd61c84043a2, the exact original dictionary was accepted by the normal host network completion path in 7.819 seconds. All 49 captured main scripts still succeeded. The prior EnglishDictionaryFetchFailure and dictionary-specific app error disappeared; the page advanced into further renderer/app initialization and displayed its generic error screen. Final DOM: 481 nodes, zero canvases, readyState complete, no captured promise rejections, 443,088,896 allocated outer guest memory bytes. The dictionary's 2.69 MB decoded bytes fit the existing 4 MiB host policy, but the actual JSON integer-array completion path and subsequent app startup incur substantial memory cost.

The guest attempted nine GETs; only the single immutable dictionary was provided from the authorized local capture and the other eight were denied. Five uncaptured module requests and both WSSs also remained denied. The actual logs include missing EventSource, denied feature-provider requests, worker SDK initialization failure, and unavailable dynamic script sources. Some of those are analytics/feature-provider/session paths, not a reason to grant authority or mimic external results. Original static renderer Wasm remains denied and uninstantiated. No canvas pixels, interaction, or snapshot-resumption gate is claimed.

### The original renderer glue

A second actual trace identifies the first denied script/module request as exactly the original HTML literal

`https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.js`.

The independent renderer audit had already captured it anonymously (wire 199,019 bytes, decoded 1,362,998 bytes, SHA-256 ed7a69e3f17be2eabd47a49153bf8f0085e727d3e8b0b92026b546f8b70e76de). It was reused locally without additional HTTP. The opt-in `STASIS_FIGMA_GLUE_REPLAY=1` only serves this exact original URL from the ignored `prototype-glue.decoded.js` file, after original-document literal, byte length and SHA validation, using the existing normal trusted module resolver. It supplies no synthetic runtime, no substitute imports, and no compiled Wasm bytes. Add this flag alongside the dictionary replay flags for the combined prerequisite trace.

In the combined exact trace, the original renderer JS was served (1,362,998 bytes, exact SHA), the dictionary completed through the real network completion API (11.477 s with shared load), and 49/49 original main scripts still returned successfully. No classic evaluator error was captured. Final DOM 481, zero canvases, readyState complete, no captured promise rejections, guest allocated **457,179,136 bytes**. The precise public renderer Wasm URL was again attempted, but remains denied in this diagnostic. This supports correct original glue source delivery, not renderer instantiation or execution.

There are four unresolved module requests. Two match immutable hashed webpack static URL shapes (not independently fetched/verified contents yet):

- `https://www.figma.com/webpack-artifacts/assets/20849-5ffb1a33cdffba9a.min.js`
- `https://www.figma.com/webpack-artifacts/assets/29348-f35020fb80fe8e59.min.js`

The other two requests remain unapproved and redacted (one has a query); no token is disclosed. Eleven GETs were attempted, only the dictionary was fulfilled locally, and six attempted sockets were denied. The page still renders only the app's generic error UI, not its prototype canvas; original renderer Wasm instantiation, actual pixels/interaction, and cold resumption are separate open gates. Large actual Wasm compilation must be measured against the app's already substantial guest memory rather than silently raising aggregate memory budgets.

### Two additional actual public chunks

Both previously observed hashed webpack URLs were fetched exactly once after one anonymous bounded HEAD, with no cookies, authorization or redirect follow. Both returned HTTP 200, immutable one-year max-age, application/javascript and gzip. Wire cap 256 KiB per chunk and decoded cap 2 MiB; exact decoded UTF-8 checked:

| Resource filename | Wire bytes / SHA-256 | Decoded bytes / SHA-256 |
|---|---|---|
| 20849-5ffb1a33cdffba9a.min.js | 982 / 15d04c1e90e7587f2a89fc4df14056b7399ee799a4e897af7485ef67ef51731b | 1,783 / 9569989979641104756302cd55b819e7151b2d9cbb145e7a9bd679b3f5b39ec3 |
| 29348-f35020fb80fe8e59.min.js | 33,309 / 50d6f985bb7d077bdea159814fe691748cf2411e87508111b213ad52bacae3dc | 92,290 / acc1b9d7dae38ec50be75e1a0ea8792311bc895e623d9886e74ffb48c00f44d6 |

The optional `STASIS_FIGMA_CHUNKS_REPLAY=1` requires all earlier redacted dictionary/glue modes and admits just these two matching decoded files through the original module resolver; there is no dynamic fetching. With both served via the original application code, 49/49 main scripts succeeded and the app reported a **new genuine deeper renderer error**: prototype app failed to preload fullscreen, TypeError: Only exported instance memory is supported. This proves the automatic original glue path reaches actual imported WebAssembly.Memory construction on the old guest, rather than merely serving its script. There were 481 nodes, zero canvases and 457,179,136 allocated guest bytes; two other unapproved opaque dynamic module requests (one with query), eleven GETs and seven socket attempts remained controlled by deny policy (only prior captured dictionary was served). This older guest has no actual WABT execution profile: the exact combined newer guest is now the next gate, not a claim that legacy memory construction works.

### Actual original binary CORS and replay gate

A single additional anonymous **HEAD** on the already captured exact original public static Wasm, with only Origin: https://www.figma.com for CORS negotiation (no authentication or cookies, no redirects or binary GET), returned HTTP 200, application/wasm, identical gzip wire length 8,541,395 and identical ETag 083bb83c608e636b8324547bd52b62f1. It genuinely includes Access-Control-Allow-Origin: https://www.figma.com and Access-Control-Allow-Credentials: true, Vary Origin. The existing original decoded binary is SHA-256 825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d, 30,411,604 bytes. No CORS header is fabricated.

The original inline bootstrap fetches that exact Wasm, calls `WebAssembly.compileStreaming` on the real response Promise, and keeps actual response/compiled Promise and other load timing/JS Promise fields in `FULLSCREEN_PRELOADS`. The original glue declares the `executeFullscreenEmscriptenCode` factory; the real webpack loader later invokes the factory and binds the actual Emscripten imported memory and functions via its Module.instantiateWasm callback. It must not be replaced with a handcrafted renderer instantiation. The application and scene data remain separate authority boundaries.

New optional flag `STASIS_FIGMA_RENDERER_WASM_REPLAY=1` requires every earlier prerequisite flag, the original literal, decoded byte length and SHA, genuine captured CORS HEAD and matching prior GET ETag, plus explicit `STASIS_FIGMA_RENDERER_MAX_MEMORY_MIB` in 768–1536. It uses the dedicated exact raw binary policy and real Fetch/Response completion, not synthetic JS or integer array serialization, and configures the explicit large + legacy + execution opt-ins. All other external requests remain denied. It is intended for the exact **combined** WABT execution guest; an isolated older guest with raw transport alone cannot demonstrate original Wasm support. The pass-through trace records actual compile/instantiate calls and safe namespace/count metadata, plus original preload field and factory presence. It neither supplies replacement imports nor alters actual return values or errors.
