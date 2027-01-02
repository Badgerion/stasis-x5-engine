# Final frame-data amendment exact graphics/WPT rerun

Frozen candidate `4f124c57c54177c3eabcf04ede012d69e4213293`, guest SHA256
`2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`,
workers `afefe5bc4c5b50789d48fc1f8212152b02fa012dfad87770d5b2fcacd6223afb`,
main bootstrap `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`,
layout `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.
Independent fresh checkout; original public captured sources and licensed
OSM local geographic tiles only. All old checkpoint and proof files excluded.
Offline refusal wrapper recorded zero curl attempts; no external network,
external layout helper, runtime/application/harness modifications.

Six fresh process exits 0, three actual cold continuations passed:

- Modern2048 `ACTUAL_RENDERED_GAME_COLD_CONTINUATION_PASS`: original worker
  init and ready, visible 1,327,104-byte framebuffer with 302,776 nontransparent
  pixels; 18/18 genuine SVG requests/replies, no rejections. Initial pixel
  SHA256 `e15fd95ec9086fab3911cba272f84d5fe3a5cef42e50a961550dd87190b02d0c`.
  Actual ArrowLeft advances model and bitmap to pixel SHA256
  `d6c889c00d952dc35f785d9cbd264e9dfa89ad8c8b2cb01ca01248b37901f971`.
  Fresh 9,721,508-byte snapshot SHA256
  `72f39c624b982e9347c5f8273adcba5d69bfb04edc6c6f998ca6d0e3a70fe5c3`.
  New process retains exact game save SHA256
  `28bd7949adfb3adeb975f329e3d7c19a626a01c3f1490779660c1527bd8805d8`,
  exact visible prior bitmap and canvas identity; genuine ArrowDown changes
  both to model SHA256 `895e6a211210133a270695fadf5ed5f2a16587cb44dcc63afc9d6afb7f4d4773`
  and pixel SHA256 `554c098ea2865b61a8428ae325cd725a3f26b9c028c703b37880834bdfd5cc69`.
  Zero cold network; unrelated denied telemetry module not fetched or faked.
- Original Rubik `RUBIK_NATIVE_WOFF2_COLD_PASS`: native page/worker font
  source SHA256 `db82ea6d8b5cd9fbca37666ef84bf695255c20b3add8506a549e69fafd580558`;
  2048 width126.48 / 2,208 painted pixels, actual 8192 cold width115.584 /
  1,963 painted pixels, correct original hashes (27e0f76b..., 5092bb20...),
  5/5 rejected invalid sources before load both realms. 5,035,300-byte snapshot,
  no cold requests.
- OSM `OSM_SELF_RENDERED_GEOGRAPHY_COLD_PASS`: original map app using 12
  self-rendered ODbL land/water tiles, no provider tile GET. Genuine 409×548
  raster all 224,132 pixels, exact prior SHA256
  `3bbc78c9de6e8df7e7b3eb9a662cb89b004c8b1978106527790445d3e68ad04d`
  after fresh 9,122,387-byte snapshot; actual zoom6 changes raster SHA256
  `09e2b0259d0e651f340182034a6eaf107326c77d151e257ca1f466955a922bbc`.
  Local land/water scope, not provider artwork or full basemap.

Pinned WPT commit `2aa891eb3024f058cba64dd21b947b49320ecafd`: original
manifest runner validated source/harness hashes and byte counts from 29
immutable files. All 27 supported selected files, **100/100 subtests PASS**,
zero harness errors or curl attempts. This is the pinned subset, not all WPT.

## Exact final Test262 rerun after frame-data amendment

Clean local pinned upstream Test262 `3bdf15a6e251c469fea90cc613486b84272785a7`,
unchanged manifest/runner, three fresh independent child processes and 15s
per-child deadlines, existing 128MiB guest cap, no lazy network fetches.
Original 408-case milestone: **399 pass, 1 unchanged fail, 8 predetermined
skips**; 400 runnable. RAB84/84, transfer92/92, typed-array38/38, Set142/142,
Promise.withResolvers12/12, RegExp Unicode sets10/10, modules10/10,
import attributes3/4, top-level await8/8. The only observed nonpass is the
same official `import-attribute-value-string-double.js` resolution negative:
expected SyntaxError, observed intentional host TypeError unsupported module
import attributes; no other failure, timeout, or harness error. Six immutable
ArrayBuffer and two unavailable host createRealm variants are the unchanged
predetermined skips. Report-only exit does not replace result counts.

| Selection | Pass | Fail | Skip | Elapsed | Full local JSON SHA256 |
|---|---:|---:|---:|---:|---|
| Milestone | 399 | 1 known | 8 | 361.503s | `a80d7bc7e5320747b58184aed661e330b823fa1ecbf8cfe5fd2adcc3256a75f3` |
| Class fields | 48 | 0 | 0 | 30.546s | `7c1884c2708d695a1a55c3be019a289c089c814d8ffe2b039c2ee079a263d21f` |
| Lexical/compiler guards | 56 | 0 | 0 | 33.659s | `cc277121be08499d41b58a4014d2afaea6160a3ee347c7cb234748234a896127` |

Lexical breakdown: 22 direct eval bindings, 24 global declarations, 10 module
aliases; all unchanged. Independent original Stasis-owned real import policy
probe `PASS_REAL_HOST_IMPORT_ATTRIBUTE_POLICY`, valid JS/JSON resolution,
4 unknown attributes denied, unauthorizedExecuted=false, no rejections.
This does not turn the known official failure into a pass. Zero curl attempts
across all three application gates, WPT, and Test262. No runtime/library/app
sources changed or upstream test code committed.
