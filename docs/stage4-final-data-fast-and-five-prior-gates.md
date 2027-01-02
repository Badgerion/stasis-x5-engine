# Exact final frame-data-separated runtime: 19 prior app gates

Exact frozen commit `4f124c57c54177c3eabcf04ede012d69e4213293`.

- guest.wasm SHA-256 `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`
- guest.js `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`
- workers.js `afefe5bc4c5b50789d48fc1f8212152b02fa012dfad87770d5b2fcacd6223afb`
- layout.wasm `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`

This reruns the complete earlier assigned fast + selected application
subset on the latest exact external frame capture data/trusted source
separation. All previous snapshots and their metadata were explicitly
removed first; separate fresh freeze and restore processes used real
original captured application bundles. No runtime modification, old
snapshot reuse or test weakening. **19/19 passed.**

| Gate | Fresh checkpoint bytes | Freeze→restore OS PID | Outcome |
|---|---:|---|---|
| MDN worker | 2,307,815 | 39→48 | FEATURE_PASS |
| MDN IndexedDB | 2,402,574 | 60→69 | FEATURE_PASS |
| MDN MessageChannel | 2,601,618 | 81→90 | MDN_CHANNEL_TRANSFER_PASS |
| MDN external iframe channel | 2,565,734 | 102→111 | MDN_EXTERNAL_IFRAME_CHANNEL_PASS |
| Canvas Breakout | 2,193,090 | 123→132 | FEATURE_PASS |
| Lit | 2,468,567 | 145→155 | FEATURE_PASS |
| jQuery | 3,297,354 | 177→186 | FEATURE_PASS |
| React TodoMVC | 2,742,984 | 208→218 | FEATURE_PASS |
| Vue TodoMVC | 2,586,140 | 240→250 | FEATURE_PASS |
| Svelte TodoMVC | 2,492,630 | 272→282 | FEATURE_PASS |
| Scientific calculator | 2,498,109 | 304→313 | FEATURE_PASS |
| sql.js GUI | 6,021,133 | 335→350 | FEATURE_PASS |
| W3 tabs | 4,608,700 | 372→385 | FEATURE_PASS |
| CodeMirror | 3,570,038 | 407→416 | FEATURE_PASS |
| 2048 | 2,481,529 | 438→447 | FEATURE_PASS |
| SQLite Fiddle | 10,791,541 | independent process asserted | SQLITE_FIDDLE_REAL_QUERY_COLD_PASS |
| Desmos | 20,227,779 | 489→498 | GRAPH_RENDER_PASS |
| JS Paint | 7,749,368 | 511→520 | FEATURE_PASS |
| Excalidraw (captured original fonts) | 11,446,367 | 542→551 | EXCALIDRAW_ORIGINAL_FONT_AND_RECTANGLE_COLD_PASS |

MDN external iframe channel verifies legitimate captured child realms,
message transfer and cold continuation under the changed frame code.
Desmos actual worker-computed curves render before and after fresh
restore with canvas identity; Paint uses real original UI line tool and
preserves bitmap/history. Excalidraw original registry 230, actual
Cascadia plus seven Excalifont faces, 626 painted glyph pixels, canvas
and font identity true, first/second real rectangle scene count 1→2,
bitmap hash 2335978886→1461280774, zero restore requests.

The previously authorized exact sql.js static capture (688,280 bytes,
Wasm SHA-256
`6918fd54c1192011b85af0365a819411285bb5579b9ae6a7308778a1750a2765`)
was served by the exact URL local replay wrapper, which verifies hash and
returns the captured original body and HTTP response metadata. One body
replay occurred. Real original GUI rendered first SUM20, restored that
result and performed second INSERT/query with SUM42. No errors or
rejections. Eight other curl attempts were refused; **no new live
network access or third-party writes occurred**.

Commands use existing fast group plus selected SQLite Fiddle, Desmos,
Paint, and Excalidraw captured-font regression routines; 2048 occurs only
once. Evidence is source-only; original captured assets and snapshots are
not committed. This is a finite subset of real-world prior gates, not
general browser parity or the separate heavy application gates.
