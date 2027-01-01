# Stage1 original Excalidraw font and rectangle cold regression

Verified in an independently copied execution checkout on 2027-01-01 UTC
against the exact stage1 runtime after upstream JavaScript, WebIDL and
bounded module-loading integration:

- Guest Wasm SHA256:
  `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`.
- Guest JS: `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`.
- Native layout: `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.
- Original public HTML: `564e606c31c34fb032bf8797d2a5b3775f8cfeb955d49d2218ac42941fc6eff6`.
- Existing `bench/realworld/probe.mjs` SHA256:
  `4a4e4f22fc07d5966c4c674dc493c6861b6f61d44c3098d1e4ce2065a9d544b2`.
- Existing strict verifier SHA256:
  `2acf62eb2217191226f7e61995dbf09d1a51d5a0af1f7c2802f37b9f3df5db9a`.

The source-only original app capture was reused with exact original
Cascadia and seven Excalifont subset manifests. The initially unavailable
original same-origin `roundRect-0PYZxl1G.js` was independently recaptured
from its real public endpoint (HTTP 200, 3,097 bytes, SHA256
`bb134a548b1cbfec3a11c641e74106cbf18077f5ecad7ef9e9f40cd3e12e8252`).
The earlier incomplete capture's freeze/restore JSON and snapshot were
explicitly discarded before running. No source code or font bytes were
substituted. The only input metadata adjustment was the copied HTML
file's independent absolute local pathname.

Original unchanged harness commands, each bounded in a separate process:

```sh
timeout 600s node bench/realworld/probe.mjs excalidraw freeze --captured-cascadia --captured-excalifont
timeout 480s node bench/realworld/probe.mjs excalidraw restore --captured-cascadia --captured-excalifont
timeout 120s node bench/realworld/excalidraw-captured-font-proof.mjs
```

The strict verifier returned **EXCALIDRAW_ORIGINAL_FONT_AND_RECTANGLE_COLD_PASS**.

- All 230 original font declarations registered, seven actual Excalifont
  subsets and original Cascadia genuinely loaded through the original
  FontFaceSet; eight authorized anonymous font requests.
- Actual rectangle toolbar and pointer interaction changed scene 0→1.
  Canvas hash changed 1096359365→1724779941, with actual painted pixels.
- First image snapshot: 10,903,888 bytes, observed freeze 8.726s.
- Fresh separate guest process (observed PIDs 6 then 10) restored in
  4.382s, exact first scene and canvas bitmap hash, same original
  canvas and Cascadia FontFace identities.
- Second genuine pointer interaction changed scene 1→2 and bitmap hash
  1769736165.
- Six original script entries reported OK, zero checkpoint error,
  unhandled/dropped rejection, or restore module/network requests.
  The only intentional denial was the unrelated original analytics host.
- Separate verifier's scratch-canvas measurement of actual loaded
  Excalifont: width 108.00000000000001 pixels (exact 108 oracle within
  numerical tolerance), 626 painted pixels, original loaded faces
  retained; no substitute source or network request.

Generated exact local evidence SHA256 (not redistributed):

| Artifact | SHA256 |
|---|---|
| freeze.json | `943b444b88868e0d290659afe1a172a391969439a8b00dd937f3b956c93244af` |
| restore.json | `400a835d7b228b815bf59f7f9bf7dba6667f0f9b4f981fa9133cae0352f698a3` |
| snapshot.bin | `0cfdb80a09712c4a36f58dc6b9a1641c1a1c94633fbc55a4c92435dcaee7f9fd` |
| strict result log | `562c1df98ba970c799db6dc9a326e536af5acee6b1a918c9ad59e06a84a861d5` |

This proves the exact preserved original app font and rectangle gate
on stage1; no claim of full Excalidraw or browser parity.
