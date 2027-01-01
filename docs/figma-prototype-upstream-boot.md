# Original Figma prototype: upstream QuickJS boot diagnostic

Baseline [PR #30](https://github.com/Badgerion/stasis-x5-engine/pull/30) rejected the original browser capability gate. The first rebuilt native QuickJS guest (upstream commit f0fd61a8dcbd85ab6cacd6fb48bef919c0bb6930; guest.wasm SHA256 62566c50a2845bd99f7a8c86e7110541706b10b2171ab0d8da35b64ff0424d0a) runs the original gate successfully with the existing experimental software WebGL2 opt-in. Both required JS features are native, genuine behaviors, not detection-name shims. The default renderer still intentionally does not advertise WebGL2.

The official public Figma Embed Kit prototype player URL is
https://www.figma.com/proto/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples?node-id=5-3 .
The bounded capture only accepts the explicit original public same-origin static webpack artifacts;
no credential/cookie/session transport, redirects, private document requests, or writes.
All original files and snapshots stay ignored locally.

```sh
python3 bench/realworld/figma-prototype-prepare.py
node bench/realworld/figma-prototype-boot.mjs
```

The original HTML contains 50 script elements, of which 49 are executable (one initial JSON data element).
38 public static resources (37,698,949 decoded bytes) captured, including the original stylesheet.
The 17,954,900-byte classic chunk `74302-7e27e54270311be7.min.js`
(decoded SHA256 a94f401272d7e0e7c9e981004fa88238888c82f65f5ed6a49ef00aeb9d5e6c12)
was isolated at a specific 32 MiB capture bound; other static assets use 8 MiB,
aggregate bound 64 MiB. This is a local trusted capture budget, not broader runtime or site access authorization.
The script recursively requests no further resources and never forwards guest network requests.
Executed original synchronous scripts then deferred scripts in original order, yielding a checkpoint per script.

## Initial upgraded result

- Original gate SHA256 5601cee3136fdbf5b8ce557d8e99b30db61b4db94cc1aa2e911ccc939023fb3c: `supported:true`, no unsupported-browser navigation, real URL retained.
- 47/49 original executable scripts returned OK. Script index 6 failed `'WebSocket' is not defined`; script index 35 (17.95 MB) failed `invalid field name` after 26.2 s. That native parser message corresponds to an overbroad class field name guard; generic standards fix is in progress, not a rewrite of the app.
- More than 37 MB static assets and original JS used 187,891,712 bytes of guest linear memory at the end of this diagnostic. Native HTML/CSS load 3.568 s. These are local measurements under load, not production latency or RSS.
- Final 334 nodes and zero canvases; no guest network transmission, no unhandled rejections observed. No actual design raster, view interaction or cold feature pass.

**Outcome: ACTUAL_FIGMA_GATE_PASSED_BOOT_UNVERIFIED.** The next concrete generic blockers are a correct WebSocket guest/host protocol plus the class field parser behavior; after those, retest the real original application and renderer. Do not count a capability check, successful script registration, or static shell as an application pass.
