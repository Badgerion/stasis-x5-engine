# Final integrated stage-four graphics regression proofs

Exact candidate `7824463` (no application or harness changes), guest SHA256
`2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`,
JS bootstrap `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`,
workers `dc0cfad4b9979851ddf30a31031a96202a4ede09676e45a2ab5ac6a340a73371`,
layout `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.
An independent clone reused original public source/resource captures and
prior locally rendered ODbL geographic tiles, but no prior snapshots or
proof outputs. All six fresh freeze/restore processes exited 0; separate
processes did the cold restores. An offline refusal wrapper recorded **zero
curl attempts**, with no external layout provider or other network access.

| Gate | Marker | Snapshot bytes |
|---|---|---:|
| Original Modern2048 / Pixi WebGL2 worker | `ACTUAL_RENDERED_GAME_COLD_CONTINUATION_PASS` | 9,700,882 |
| Original Rubik variable WOFF2 | `RUBIK_NATIVE_WOFF2_COLD_PASS` | 5,032,840 |
| Original OSM application / geographically rendered tiles | `OSM_SELF_RENDERED_GEOGRAPHY_COLD_PASS` | 9,116,907 |

## Modern2048

Original scripts executed; actual worker returned init and ready separately,
with all 18 original SVG bitmap requests/replies and native sampler-color
raster writing the canvas. The actual visible canvas (not opacity-0) owned
1,327,104 framebuffer bytes, 302,776 nontransparent pixels and first bitmap
SHA256 `e15fd95ec9086fab3911cba272f84d5fe3a5cef42e50a961550dd87190b02d0c`.
Genuine ArrowLeft changed the game save and visible bitmap to
`8d151c992dd579e20af3cfd54c25a6be35fae1984076dc84ffe68316b067e69e`.
Snapshot SHA256 `cad8ea54cca202577ef7f23155188b937eaa4a9159c228bbdcfb5e651e86f2d3`.
In a new OS process the same canvas identity, game SHA256
`a2ceeaeda73f7ccac068d755f6417133c1b2aa670505f3d0b0a64ffbf505bc7e`,
and exact bitmap remained. Actual ArrowDown then changed the game SHA256 to
`516978d4dbf4a023efecf233a529d78b5bd57eb6f152754b9e3a83c8ca00b066`
and bitmap SHA256 to `afcb0bcbd019e426dfa2d3270eaa49d11d5848e742c480c8cde7fdc801d022ac`.
18/18 SVG transactions retained, no unhandled rejection or cold request.
The unrelated external analytics module stayed explicitly denied as in prior
runs; no fake module, external egress, or fabricated output.

## Rubik

Original Rubik-VariableWeight.woff2 source SHA256
`db82ea6d8b5cd9fbca37666ef84bf695255c20b3add8506a549e69fafd580558`.
Page and worker use actual native loaded font, with 5/5 malformed-source
rejections before load in both realms. First text 2048 width 126.48, 2,208
painted pixels SHA256 `27e0f76b41511dc8cc08fcdcbe11e14ec66afa23d950d1502855283beb707e90`.
Cold continuation text 8192 width 115.584, 1,963 painted pixels SHA256
`5092bb204dd5f49c3cf6c530a3479f2aa64a810c26ad6d1aa478615ccc7355c0`.
Worker retains loaded font at weight 600; no cold font request.

## OSM geographic raster

12 self-rendered 256x256 tiles from the pinned ODbL land polygon source
SHA256 `99ea84fe03cdd854a59322daa621d1a699bbb5bf179dcbcdd2b27a29e55ab72c`;
68,265 geographic records and 2,849 intersecting record/tile pairs.
Initial actual 409x548 visible geographic raster had all 224,132 pixels
painted and SHA256 `3bbc78c9de6e8df7e7b3eb9a662cb89b004c8b1978106527790445d3e68ad04d`.
Fresh restoration preserves map/control identity and the same raster; genuine
zoom from 5 to 6 produces SHA256
`09e2b0259d0e651f340182034a6eaf107326c77d151e257ca1f466955a922bbc`,
all 224,132 pixels painted. Geographic land/water only, using licensed data,
not provider raster responses or full basemap. No tile provider GET.

## Pinned upstream WPT selection

All 29 exact source/license/harness files in `bench/conformance/wpt-subset.json`
were verified against their pinned SHA256 and byte counts before execution.
Original upstream commit `2aa891eb3024f058cba64dd21b947b49320ecafd`, upstream
`testharness.js`, no patched assertions or fabricated results. On this same
exact candidate `node bench/conformance/wpt-subset.mjs --supported-only`
ran all 27 selected supported test files, **100/100 subtests PASS**, zero
failing files/harness errors and zero curl attempts. This is the explicitly
pinned subset, not all of WPT.
