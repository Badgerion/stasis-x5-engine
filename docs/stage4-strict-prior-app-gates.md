# Stage-four strict original application regression checks
Frozen runtime: local commit `7824463956501a8828fb7a05593fb77eea914f28`, no runtime changes.
- `assets/guest.wasm`: `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`
- `assets/guest.js`: `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`
- `assets/workers.js`: `dc0cfad4b9979851ddf30a31031a96202a4ede09676e45a2ab5ac6a340a73371`
- `assets/layout.wasm`: `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`

The original strict-small and Mermaid runners use the prior captured public source and network fixtures, copied into an isolated checkout. Existing snapshot and restoration artifacts were deleted; each freeze and cold restore used a separate process. No application source substitution, native layout helper or live provider requests; invocation of curl is refused locally and counted. Fixture manifest HTML paths point at the identical copied capture bytes. SQLite checked separately by another lane.

| Gate | Fresh snapshot bytes | Freeze PID → restore PID | Observed |
|---|---:|---|---|
| Backbone TodoMVC | 2,604,401 | 47 → 56 | BACKBONE_COLD_PASS, same model/filter, actual checkbox completes first task; actual second task is added. |
| Stopwatch | 4,808,462 | 68 → 78 | STOPWATCH_COLD_PASS, running 1.234s checkpoint and actual subsequent continuation. |
| JSON editor | 12,127,559 | 90 → 99 | JSON_EDITOR_COLD_PASS, real Astro editor and DOM object identity; first boolean interaction false→true, cold second true→false, exact count and zero restore network/module requests. |
| HN Search | 6,908,543 | 111 → 120 | HN_SEARCH_COLD_PASS, actual 30 visible articles from prior original QuickJS query response; new WebAssembly query yields original captured response and new titles. |
| Monaco external worker | 2,284,702 | 132 → 141 | MONACO_EXTERNAL_WORKER_BOOT_PASS, original 251,818-byte worker SHA-256 `816b0b9a5aa5626cbd29b19cf74a792829badeb8292316b88b1046dc0ecf2b4c`, true worker ready event. |
| Monaco editor | 12,698,656 | 153 → 162 | MONACO_EXTERNAL_WORKER_EDITOR_PASS, exact model, selection and painted three lines retained, identity true, second real edit produces three changed lines, no cold network, logs or unhandled rejections. |
| Dillinger draft + editor preview | 21,625,174 | 183 → 192 | DILLINGER_EDITOR_PREVIEW_PASS, original draft renamed and retained; genuine Monaco identity, stored markup and sanitized preview retained, post-cold edit and preview updated. No rejections. |
| Mermaid live editor + SVG | 29,327,184 | 213 → 222 | MERMAID_EDITOR_COLD_PASS; actual keyboard input produced two rendered Monaco lines and SVG graph-3 with labels Stasis checkpoint / Snapshot retained and two connection paths. Cold model and original graph/editor identity retained, new actual edit produced graph-4 with labels Stasis restored / Cold continuation and two connection paths. Zero cold module/source/network requests, logs and rejections. |

Analytics and unrelated optional scripts remain refused rather than substituted. Exactly one refused curl attempt across all eight gates. All eight assigned strict-small and Mermaid gates passed on this exact runtime; original captured fixtures only. Fresh Mermaid bootstrap 26,832,157 bytes, PID204, graph editor checkpoint separate PID213, fresh cold process PID222. No prior snapshots reused. No external writes or provider access.
