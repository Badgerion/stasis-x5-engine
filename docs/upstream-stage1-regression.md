# Stasis upstream compatibility: stage 1 prior app regression checkpoints
Source-harness base: `6c10e4fd2ebd28bd21a1a67ec4575ff971aeef47`. Executing exact copied stage1 guest `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`, guest.js `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`, layout `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`. Full `src/` and `assets/` directory comparison with root candidate matched at copy time. No runtime modifications in this test clone. Capture cache local-only and ignored; exact prior snapshots never reused.

Public anonymous original HTML, direct initial JS/CSS/preloaded assets from existing prepare.py with no redirects or credentials. Extra source prewarm is limited to explicit same-origin literal module imports/current route nodes, prior exact authorized app resource URLs, and existing worker/plugin captures. Each extra source download has explicit byte/time/count bounds and HTTP200 check; no denied transport bypass. OSM dataset is separate ODbL geography acquisition, no original tile provider request.

| Original page | Script entries | Initial asset bytes | Original HTML SHA256 | Missing |
|---|---:|---:|---|---|
| 2048 | 16 | 58197 | c106584a721e80abc5bfdc3596ec90c33710ecf7e320892020b002cba684aed3 |  |
| backbone-dist | 12 | 166969 | f1b6632bef11e3d7716af0a47a20d877874706b1813cb645ba261824529c8223 |  |
| calc | 4 | 52687 | 6463224afecc645171e1900496a18d9e010409176e0a55f3b64ce0af5ba99c5c |  |
| codemirror | 6 | 511616 | a2d4f0432b758340b57cc8841bae7fcdc7729f3ade11151ee7ab75e71a0f72e5 |  |
| desmos | 5 | 6217041 | cc623ca53a2cebe838c5966cd9a56a9b360f442b135cdcdd3f066bc3ba1b6f0c |  |
| excalidraw | 6 | 2299965 | 564e606c31c34fb032bf8797d2a5b3775f8cfeb955d49d2218ac42941fc6eff6 |  |
| hn | 2 | 2654566 | aa635d88b6a63106ba7dba71bbe456efa3c047ec1c5a25bd7dde44927ce1c824 |  |
| jquery | 3 | 842978 | 8c1bb4a3aefda8cbe93a7e7c46b1e8811bd8594121680274e0e50c75b35fe3fa |  |
| json | 6 | 152277 | acb8e042fdb55d32b63bbb1fc547ba7906f0c244ec7e82514735d9389181065b |  |
| lit | 2 | 43222 | b27ffb1ce07c58f585558baec148dee2df2c972234771a31ee9f19749026734e |  |
| markdown | 20 | 622607 | c2fb9762ba13209aa6c29e96894b46b0166c58a1e91496bbd1a5f600791f4946 |  |
| mermaid | 1 | 689897 | c3f69349e1684ce552fd8ef8334713b2d91342719a2cf4fbf4f4600f96aaa003 |  |
| osm | 4 | 2169083 | 64c5924d3496e2cb90029899f86dc3d53cecb4086bdd1e9c04b2ffaa432617f3 |  |
| paint | 53 | 2218871 | 7eb622da9f6c3580bbeb4e1bc287bf6b57763b0fb3b7d121c9bab1a671d6dd15 |  |
| play2048 | 4 | 1176716 | 38b51be1c7762d6cf6095ef0cea4690f14dd6d9acab2a366c11a51f60c3ee929 |  |
| react | 12 | 828819 | 4f779ded4e8e3336faf05e909b35100b1b352e28cdcb94a2fa99bf29bba7803b |  |
| sqlite | 2 | 333918 | 8494e4352ce69b2efc333cfe1a33d8ebcbc781e8e7a92e9286f1e045f5da5927 |  |
| sqljs | 3 | 500360 | d78848dbf3b11d0283495de8d87ec8299c7de4786a5af5d964572be758f3d89a |  |
| stopwatch | 12 | 732830 | 0da00b780f46d68f736b3c6a4f92872cc54b5eacda36a1a7dbfe028147d43991 |  |
| svelte | 7 | 1075389 | 0bd6390b00b8f3128c6b29fb5a97362d17f04cb4096004f4c83fc7004ded4376 |  |
| todo | 2 | 248066 | 23b40a8b71f26e44f3e72e682188a3ab238d17fd375ff0ec06295af9971fa959 |  |
| todo-svelte | 2 | 56504 | abac3c3059082f000b10e40c0ee9afbcc8bba45ff9dc49a5f682a7f4451a266d |  |
| todo-vue | 2 | 107224 | 8d2fb97cb255c5bd26f19214a4c8992ed87c60592a19645a3dcdbba2790da697 |  |
| vue | 6 | 362512 | 65910c93e264f089b3f4f19a270959922cdc7ea37033bde878974bd6cba5684d |  |
| w3 | 12 | 397289 | 29285761eaa9e30d55b978cd245996a3d48a4c81f17d0d8df2b120a323f332d3 |  |


The initial SQLite Fiddle download returned HTTP503 once; one ordinary repeat after source preparation succeeded. All 25 current manifests have assets. Actual deployment assets may differ from old captures; no assumption of parity. Notably Desmos original HTML and both resource hashes, Excalidraw original HTML and helper/index assets, all 8 strict original loaded fonts and fallback source, original MDN and Breakout content hashes, SQLite module/Wasm, Svelte compiler and nested parser, Vue runtime, Monaco pinned worker, Sandpack/Babel and gallery canary packages and Rubik font match the previous documented evidence where exact hashes exist.

Independent static capture logs: preparation-small/heavy/static/excalidraw-fonts/sandpack/companions/svelte-workers/rubik-oracle/older, prewarm-static and prewarm-sveltekit-route; ignored local files. The exact separately licensed simplified-land ZIP SHA `99ea84fe03cdd854a59322daa621d1a699bbb5bf179dcbcdd2b27a29e55ab72c` and all twelve offline tiles are in `osm-geographic/`. No tile URL network call made.

The source-preparation baseline ran actual original worker, IndexedDB and Breakout freeze/restore gates with unchanged released guest `1843ac9a6db36a7ecc688080448f1bd2697c0c20bdfdc576d626ce40739cff90`; all three passed, exact Breakout pixels preserved. Those old snapshots and metadata were deleted before copying stage1 runtime. Baseline logs alone remain; they are not candidate proof.

All application captures and the local grouping driver remain ignored. Reproduction uses the exact checked-in individual harness commands in [production-checklist](production-checklist.md) and its linked seventh/sixth evidence; prepare the matching public inputs first, use `STASIS_REALWORLD_REUSE_CACHE=1` where supported, and generate new freeze/restore checkpoints from the candidate. No optional native layout helper was used. Each gate ran in two new OS processes under bounded wall time and explicit terminal success checks. OSM geography remains separate from denied original tile delivery. No new compatibility claim follows from a script exit alone.

## Exact Stage1 fast matrix (15/15 feature passes)

Separate freeze and restore OS processes. Existing strict action and result checks, original app unchanged. Snapshot sizes and cold restore ms are observed shared-compute values, not throughput promises.

| Gate | Snapshot bytes | Cold restore ms | Freeze→cold PID | Result |
|---|---:|---:|---|---|
| 2048 | 1,960,791 | 3013 | 410→419 | FEATURE_PASS |
| calc | 1,997,738 | 2054 | 279→288 | FEATURE_PASS |
| canvas-breakout | 1,803,047 | 519 | 98→107 | FEATURE_PASS |
| codemirror | 3,100,251 | 750 | 379→388 | FEATURE_PASS |
| jquery | 2,752,233 | 922 | 152→161 | FEATURE_PASS |
| lit | 2,160,373 | 649 | 120→130 | FEATURE_PASS |
| mdn-external-channel | 2,243,147 | 3390 | 77→86 | MDN_EXTERNAL_IFRAME_CHANNEL_PASS |
| mdn-indexeddb | 1,814,468 | 600 | 35→44 | FEATURE_PASS |
| mdn-message-channel | 2,252,813 | 1171 | 56→65 | MDN_CHANNEL_TRANSFER_PASS |
| mdn-worker | 1,762,213 | 693 | 14→23 | FEATURE_PASS |
| sqljs | 5,153,380 | 4206 | 310→321 | FEATURE_PASS |
| todo | 2,567,193 | 629 | 183→193 | FEATURE_PASS |
| todo-svelte | 2,209,088 | 1957 | 247→257 | FEATURE_PASS |
| todo-vue | 2,329,400 | 3596 | 215→225 | FEATURE_PASS |
| w3 | 4,170,041 | 928 | 343→357 | FEATURE_PASS |

SQL.js actual worker persisted the first output row 20 and real second result 42; all seven generic previously specified small probes passed, with W3/CodeMirror/legacy 2048 extra. Breakout exact prior 24,012 painted pixels, bitmap hashes 2600025901→3825650861, exact restore→2681581869→4287142189. MDN srcdoc and external channel passed actual queued continuation; IDB verified only beta retained after real delete.

## Strict small-app progress (8/8 completed)

| Gate | New snapshot bytes | Cold restore ms (where measured by gate) | Behavior |
|---|---:|---:|---|
| Backbone TodoMVC | 2,112,439 | 1870 | Actual task, cold completion and second task, matching model/filter. |
| SQLite Fiddle | 10,019,522 | 4451 | Actual SQLite 3.55 shell SUM 20→42, eight turns per query. |
| Timeanddate stopwatch | 4,279,403 | 1317 | Real elapsed 1,234→3,234, pause holds, resumed to 4,234. |
| JSON Editor Online | 11,116,977 | 3001 | Actual Astro/React editor flag true→false, count retained, zero cold module/network calls. |
| HN Algolia search | 6,382,031 | 1346 | Actual read-only bounded search QuickJS→WebAssembly, 30 rendered articles, fresh captured real responses. |
| Monaco worker startup | 1,728,932 | — | Actual exact CDN worker boot awaited across cold restore, one authorized import. |
| Monaco external worker editor | 12,262,968 | 2601 | Actual upstream editor first Markdown edit, restored model/selection/identity, newly rendered second edit with no source reload. |
| Dillinger editor/preview | 21,220,136 | 4305 | Three fresh processes: actual draft create/rename, 20,002,433-byte checkpoint, original Markdown editor edits/save/sanitized preview, exact model/editor/selection/draft identity retained. Real second edit rendered and persisted; app strips unsafe onerror and javascript URL before and after. Zero cold transport/rejections; known unrelated ads excluded. |


## Heavy graphics progress

- **Desmos GRAPH_RENDER_PASS:** exact original combined HTML/script/CSS SHA `8704dfa4112edfcc4e1a749a33a9ee0437e0ed906fd5b47c3640c9b243091f16`; actual calculator paint grid hash 544794517→2896695567, 2,066 red pixels around all seven expected parabola math neighborhoods, 15 worker ticks. 19,161,910-byte new snapshot (PID 12); distinct PID 21 cold restored exact original graph hash, object/reference identity, and actual green line added in 7 ticks. Final hash 607881684, 2,049 red and 2,262 green pixels hitting all 14 exact math neighborhoods. Cold restore 7,232 ms; no blocked transport, resolver reads or diagnostic errors after cold.
- **Original JS Paint software Line FEATURE_PASS:** exact first 37 black pixels and 683×384 actual canvas, original identity, hash 1984731660 preserved. Actual second pointer gesture changes drawing and history; generic strict report passed. 6,892,878-byte new snapshot, restore 1,279 ms.
- **Original Excalidraw strict font/rectangle gate, first run not proven:** current capture has real 230 declarations, eight actual exact original font loads, first and second rectangle interactions; strict proof correctly rejected one missing module in captured-only mode: original observed same-origin `roundRect-0PYZxl1G.js`. It has now been recaptured HTTP200, 3,097 bytes, SHA-256 `bb134a548b1cbfec3a11c641e74106cbf18077f5ecad7ef9e9f40cd3e12e8252`. No success counted for first run and no runtime patch just to hide this error. The separate clean rerun with the complete corrected original source succeeded (below).

- **Original Excalidraw strict font/rectangle gate corrected recapture pass:** independent exact stage1 candidate, freeze/cold PIDs 6→10, new 10,903,888-byte snapshot SHA-256 `0cfdb80a09712c4a36f58dc6b9a1641c1a1c94633fbc55a4c92435dcaee7f9fd`, freeze 8,726 ms, restore 4,382 ms. Genuine original scene count 0→1→2, canvas hashes 1724779941→1769736165, original canvas and original FontFace identities survived, all 230 declarations and exact eight original font loads. Independent actual Excalifont glyph width 108 and 626 painted pixels. All six original scripts OK in both phases; no restore network/resolver calls, unhandled rejections or errors. Deliberately denied unrelated analytics remains explicit. `EXCALIDRAW_ORIGINAL_FONT_AND_RECTANGLE_COLD_PASS`, after exact original missing source recapture only; no app/runtime patch.

- **OpenStreetMap self-rendered geographic layer `OSM_SELF_RENDERED_GEOGRAPHY_COLD_PASS`:** actual OSM application; original publicly available ODbL land polygon archive SHA-256 `99ea84fe03cdd854a59322daa621d1a699bbb5bf179dcbcdd2b27a29e55ab72c`, 68,265 geographic records, 2,849 intersecting record/tile pairs, twelve 256×256 self-rendered geographic land/water tiles. Actual 409×548 map with all 224,132 pixels painted, exact first SHA `3bbc78c9de6e8df7e7b3eb9a662cb89b004c8b1978106527790445d3e68ad04d` maintained through cold restore, then actual zoom to 6 produces `09e2b0259d0e651f340182034a6eaf107326c77d151e257ca1f466955a922bbc`. Strict geographic-only scope: not original provider raster responses or full commercial basemap; no provider tile GET.

- **Modern original Play2048 Pixi WebGL2 worker `ACTUAL_RENDERED_GAME_COLD_CONTINUATION_PASS`:** actual app script modules, actual first ArrowDown score 0→4, 1,327,104-byte framebuffer with 302,776 nontransparent pixels and hash 226658381→1874282761, 18 real SVG bitmap requests and replies. Fresh restore held exact painted hash and canvas identity; actual ArrowLeft score 4→12 and distinct hash 912633629 (166 colors); 18/18 SVG transactions retained, zero rejections. Excluded unrelated analytics explicit.

- **Original Rubik variable-weight WOFF2 `RUBIK_NATIVE_WOFF2_COLD_PASS`:** same SHA-256 `db82ea6d8b5cd9fbca37666ef84bf695255c20b3add8506a549e69fafd580558`, real main and worker FontFace use; first 2048 text width126.48, 2,208 painted pixels SHA `27e0f76b41511dc8cc08fcdcbe11e14ec66afa23d950d1502855283beb707e90` retained through 4,366,142-byte snapshot. New 8192 text width115.584, 1,963 painted pixels, different SHA `5092bb204dd5f49c3cf6c530a3479f2aa64a810c26ad6d1aa478615ccc7355c0`. Both realm identities and pre-load rejection checks maintained; zero restore font requests.

- **Mermaid genuine full editor and SVG `MERMAID_EDITOR_COLD_PASS`:** first full bootstrap hit the existing 600-second outer cap while collecting actual same-origin modules (211 captured files), no pass asserted for that attempt. Single bounded repeat reused those original bytes: all 272 original modules OK, actual mounted Monaco editor and 62 SVGs, 25,440,880-byte boot snapshot, 9,700 ms snapshot serialization. First actual editor interaction after restored boot creates SVG graph-3 with labels `Stasis checkpoint` and `Snapshot retained`, real visible connection paths, exact model/editor identities; one additional genuine editor worker source taken from original URL successfully. Fresh 28,154,899-byte editor snapshot SHA-256 `8717c11b8fb11d5baa80a898dafb8c5e2ada20b376ef76a5a9628d6cec08264d`, distinct PID82→92, 5,129 ms cold restore: exact first graph+editor identity and text retained. Actual next edit creates graph-4, new labels `Stasis restored` and `Cold continuation` with connection paths, editor remains identical. Zero cold requests, network, logs or rejections. First timed-out transport/capture attempt remains documented but resolved without runtime or app changes.

## Status boundary

The exact stage1 runtime passes **all 30 assigned prior gates** above, including the separately rerun Excalidraw capture. Two initial incomplete gate attempts (original module missing in Excalidraw; time cap while capturing original Mermaid modules) were resolved by actual original-source capture and repeat, not runtime/app patches. This evidence closes this assigned stage1 group only, not the full checklist/release claim. Separately assigned Vue/React/Sandpack/Svelte compiler gates require their own fresh strict results on this candidate (or a subsequent candidate). No Hollow changes.
