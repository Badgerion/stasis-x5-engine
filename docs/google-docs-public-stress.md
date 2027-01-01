# Public Google Docs compatibility diagnostic

This is an anonymous, strictly read-only diagnostic, **not an editing pass**. Run from released main `432d76b4d34da168bb4d0eec30b007ce0a6c8ac0` with the shipped guest (`1843ac9a6db36a7ecc688080448f1bd2697c0c20bdfdc576d626ce40739cff90`) and portable native layout (`6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278`), not Chromium.

Direct anonymous GET to [Docs create](https://docs.google.com/document/u/0/create) returned HTTP302, empty body, and a Google Accounts ServiceLogin redirect. The general Docs entry returned HTTP302 to the marketing About page. Neither redirect was followed. No authenticated account or external document was modified.

The [official Google Docs API Apps Script quickstart](https://developers.google.com/workspace/docs/api/quickstart/apps-script) identifies [this public sample document](https://docs.google.com/document/d/195j9eDD3ccgjQRttHhJPymLJUCOUjs-jmwTrekvdjFE/edit). Its original Docs client served HTTP200 anonymous; the source was loaded unmodified. The sample is *not our scratch document*, so no editing, comments, copying or share actions were attempted. Network bridge denies all guest requests, and module bridge serves only two exact observed same-origin static assets from local, hash-checked anonymous captures. Account/analytics module requests remain denied. All captures and snapshots are local ignored files.

## Reproduction

```sh
python3 bench/realworld/google-docs-public-prepare.py
node bench/realworld/google-docs-public.mjs freeze
node bench/realworld/google-docs-public.mjs restore
```

The original app can evolve; this is a live diagnostic, not a frozen fixture. The prepare script refuses unauthorized hosts/non-200 responses, bounds capture bytes, and refuses changes to the two pinned dynamic assets. On a changed deployment, only initial assets may be replayed. Do not broaden scope to arbitrary account/document endpoint traffic. No fixture source, HTML, headers, snapshots or document contents are committed.

## Observed captures (Jan 1, 2027)

| Original resource | Bytes | SHA256 |
| --- | ---: | --- |
| Sample HTML | 159934 | 475feb785d03324757cc42ae1576602eeee0a90cd563055e8611a3b7f48eef41 |
| kix_core | 3526758 | 90603f043b1690a1ec883f96dc9f3903dc3b201f8f93e249103c9d4229291e14 |
| KixCss_ltr | 4191197 | b3ef5636f46cd142391b9389959dff6a88daab642267285504404900a2725826 |
| gstatic OG stylesheet | 5785 | 33851ef6110c04e56df55a867ba3730a70f317a3a879e2ecf5504afd6c1d8a22 |
| kix_nestedsketchycore | 363122 | 05be6accaf8f31236e47154b644f660de8fc87800ff47a465221cbc6e55323f6 |
| kix_app | 3076278 | a3a0cc59703ec767cb0662ae2b641fd2b432bbe2e7430a412f31d9a7c4f61619 |

Initial original HTML contained 30 classic script entries. All executed successfully; native HTML+CSS load took 1.236s, classic startup 17.872s, snapshot 16,676,533 bytes in 3.464s, and original app-view editor object restored identically in 1.745s. Two actual canvases and seven real menu items (File, Edit, View, Tools, Help, Accessibility, Debug) were present. No `.kix-page` nodes; no initial application errors or rejected promises. Later timers exposed the first two unprovided modules: `kix_nestedsketchycore` and Google account OG JS. Only the exact same-origin application module was added.

With `kix_nestedsketchycore`, the original 816x1056 content tile contained 442 black opaque pixels (not evidence of a complete document render); exact FNV-1a pixel hash 2499106645 before and after cold restore. Snapshot 16,322,373 bytes in 3.435s, restore 1.077s, editor identity retained. No guest network transport; the next real requested static application chunk was `kix_app`, and the ordinary View menu click did not create a menu popup with that chunk unavailable. The OG account module remained deliberately denied. The exact observed `kix_app` chunk was captured for one final bounded diagnostic.

Final bounded run with both observed chunks:

- **30/30** original HTML script entries reported OK; both dynamic captures supplied to original client; 570 live DOM nodes, two canvases, seven real menu items, no `.kix-page` nodes.
- Native page load 1.459s, original classic scripts 24.639s, freeze 5.398s, snapshot **26,413,224 bytes**, fresh-process restore **1.164s**, original app editor object's identity retained.
- Same original content tile dimensions 816x1056, 442 black/opaque pixels, hash 2499106645 before and cold. This measures actual retained canvas bytes but does not establish the visible text or full document pixels.
- The first next static dependency observed was `kix_docos` (not supplied). The intentionally denied unrelated OG JS remained denied. Three guest same-origin GET requests, including one credentials-include mode, were rejected by the local operator; two more were rejected after restore. No guest request was transmitted. Startup tick logged `CustomError: Error in protected function: Deferred has already fired`; there were no unhandled promise rejections. No restored tick error.
- Dispatching mousedown, mouseup and click to the real original View menu produced no verified View menu popup; a language menu was present in the output, not evidence of the requested View interaction. No page edit was attempted and no external file was changed.

**Result: PARTIAL original application bootstrap / snapshot / cold continuation, not a viewer or editing pass.** The next precise work is a separately approved read-only capture of `kix_docos` and classification of the denied document GET dependencies, then a reproduction of the real Deferred lifecycle issue. Actual editing needs an explicitly authorized disposable scratch document and a legitimate Google session. Neither the static sample nor denial of network authority demonstrates fully rendered Google Docs or production session compatibility.
