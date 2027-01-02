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
