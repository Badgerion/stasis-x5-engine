# Final stage-four fast and selected original-application regressions

Exact frozen candidate `7824463956501a8828fb7a05593fb77eea914f28`.

- guest.wasm SHA-256 `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`
- guest.js `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`
- layout.wasm `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`
- workers.js `dc0cfad4b9979851ddf30a31031a96202a4ede09676e45a2ab5ac6a340a73371`

The existing original-application harnesses ran serially on an isolated
checkout, using previously captured immutable source/output-independent
assets. Every freeze was newly generated; every restore used a fresh OS
process. No prior snapshots were reused. Original strict feature checks
were not weakened. 2048 is counted once.

| Gate | Fresh snapshot bytes | Freeze→restore OS PID | Result |
|---|---:|---|---|
| MDN worker | 2,286,778 | 12→21 | FEATURE_PASS |
| MDN IndexedDB | 2,399,001 | 33→42 | FEATURE_PASS |
| MDN MessageChannel | 2,589,765 | 54→63 | MDN_CHANNEL_TRANSFER_PASS |
| MDN external iframe channel | 2,590,226 | 75→84 | MDN_EXTERNAL_IFRAME_CHANNEL_PASS |
| Canvas Breakout | 2,188,410 | 96→105 | FEATURE_PASS |
| Lit | 2,474,306 | 118→128 | FEATURE_PASS |
| jQuery | 3,292,764 | 150→159 | FEATURE_PASS |
| React TodoMVC | 2,742,516 | 181→191 | FEATURE_PASS |
| Vue TodoMVC | 2,583,697 | 213→223 | FEATURE_PASS |
| Svelte TodoMVC | 2,490,349 | 245→255 | FEATURE_PASS |
| Scientific calculator | 2,501,409 | 277→286 | FEATURE_PASS |
| sql.js GUI | 6,026,010 | 7→22 | FEATURE_PASS (exact-body retry) |
| W3 tabs | 4,622,911 | 340→353 | FEATURE_PASS |
| CodeMirror | 3,569,404 | 375→384 | FEATURE_PASS |
| 2048 | 2,484,793 | 406→415 | FEATURE_PASS |
| SQLite Fiddle | 10,776,482 | independently checked by harness | SQLITE_FIDDLE_REAL_QUERY_COLD_PASS |
| Desmos | 19,982,582 | 457→466 | GRAPH_RENDER_PASS |
| JS Paint | 7,762,867 | 479→488 | FEATURE_PASS |
| Excalidraw (original fonts) | 11,454,266 | 510→519 | EXCALIDRAW_ORIGINAL_FONT_AND_RECTANGLE_COLD_PASS |

**19/19 passed.** Desmos validates actual worker-computed curve pixels,
canvas identity and a second graph. Paint performs genuine original
line-tool input with retained bitmap/history. Excalidraw registered 230
original font faces, loaded Cascadia plus seven Excalifont faces, retained
canvas and font identity and drew a second real rectangle (scene 1→2,
pixel hash 238729782→3170778758); zero restore requests.

## Exact sql.js static-capture recovery

The first offline run denied the required original public GET
`https://sql.js.org/dist/sql-wasm.wasm` because the earlier capture had
stored headers but not body bytes. Emscripten then fell back to unsupported
synchronous XHR; this run correctly returned NOT_PROVEN.

One separately authorized bounded, anonymous exact GET (no credentials,
cookies or redirects; max 2 MiB; 25 second timeout) replenished the
missing immutable body. HTTP 200, actual `application/wasm` content
type, ACAO '*', validated Wasm v1 magic, size 688,280 bytes and ETag
`W/"6afeb9cc-a8098"` matched earlier response metadata. Captured body
SHA-256 `6918fd54c1192011b85af0365a819411285bb5579b9ae6a7308778a1750a2765`.
No protected resources, source modifications or fake result were used.

For the new fresh freeze and cold restore, the existing real network
completion path received actual captured headers and bytes from an
exact-URL local replay wrapper, which verified the body hash and denied
every other request. Only one captured body replay occurred. The original
UI genuinely rendered SUM20; first result tab survived restoration; a
second real INSERT/query yielded SUM42 in a new result tab.
No errors, script errors or unhandled rejections. This retry supersedes
the first missing-body NOT_PROVEN result. All other curl attempts
(10 total over the entire selected matrix) were refused; no other live
network calls or third-party writes.

Commands are the existing `run-prior-stage1.sh fast` gates, plus
`sqlite-fiddle.mjs`, `desmos-graph.mjs`, `probe.mjs paint`, and
`probe.mjs excalidraw --captured-cascadia --captured-excalifont` with
strict `excalidraw-captured-font-proof.mjs`; both freeze and restore run
as separate invocations. Local captured source/assets and snapshots are
not committed. This verifies the 19-gate subset only, not the remaining
separate heavyweight applications or entire browser parity.
