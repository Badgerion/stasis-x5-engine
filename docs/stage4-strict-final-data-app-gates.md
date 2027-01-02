# Stage-four strict original application regression checks
Frozen runtime: local commit `4f124c57c54177c3eabcf04ede012d69e4213293`, no runtime changes.
- `assets/guest.wasm`: `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`
- `assets/guest.js`: `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`
- `assets/workers.js`: `afefe5bc4c5b50789d48fc1f8212152b02fa012dfad87770d5b2fcacd6223afb`
- `assets/layout.wasm`: `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`

The original strict-small and Mermaid runners use the prior captured public source and network fixtures, copied into an isolated checkout. Existing snapshot and restoration artifacts were deleted; each freeze and cold restore used a separate process. No application source substitution, native layout helper or live provider requests; invocation of curl is refused locally and counted. Fixture manifest HTML paths point at the identical copied capture bytes. SQLite checked separately by another lane.

| Gate | Fresh snapshot bytes | Freeze PID → restore PID | Observed |
|---|---:|---|---|
| Backbone TodoMVC | 2,609,132 | 46 → 55 | BACKBONE_COLD_PASS, same model/filter, actual checkbox completes first task; actual second task is added. |
| Stopwatch | 4,818,770 | 67 → 77 | STOPWATCH_COLD_PASS, running 1.234s checkpoint and actual subsequent continuation. |
| JSON editor | 12,164,141 | 89 → 98 | JSON_EDITOR_COLD_PASS, real Astro editor and DOM object identity; first boolean interaction false→true, cold second true→false, exact count and zero restore network/module requests. |
| HN Search | 6,912,586 | 110 → 119 | HN_SEARCH_COLD_PASS, actual 30 visible articles from prior original QuickJS query response; new WebAssembly query yields original captured response and new titles. |
| Monaco external worker | 2,276,502 | 131 → 140 | MONACO_EXTERNAL_WORKER_BOOT_PASS, original 251,818-byte worker SHA-256 `816b0b9a5aa5626cbd29b19cf74a792829badeb8292316b88b1046dc0ecf2b4c`, true worker ready event. |
| Monaco editor | 12,741,217 | 152 → 161 | MONACO_EXTERNAL_WORKER_EDITOR_PASS, exact model, selection and painted three lines retained, identity true, second real edit produces three changed lines, no cold network, logs or unhandled rejections. |
| Dillinger draft + editor preview | 21,613,090 | 182 → 191 | DILLINGER_EDITOR_PREVIEW_PASS, original draft renamed and retained; genuine Monaco identity, stored markup and sanitized preview retained, post-cold edit and preview updated. No rejections. |
| Mermaid live editor + SVG | 29,013,070 | 212 → 221 | MERMAID_EDITOR_COLD_PASS; actual keyboard input produced two rendered Monaco lines and SVG graph-3 with labels Stasis checkpoint / Snapshot retained and two connection paths. Cold model and original graph/editor identity retained, new actual edit produced graph-4 with labels Stasis restored / Cold continuation and two connection paths. Zero cold module/source/network requests, logs and rejections. |

All eight assigned gates passed exact latest runtime. Fresh Mermaid bootstrap 26,741,289 bytes, PID203, then separate editor checkpoint and cold editor process. Exactly 1 locally refused curl attempt(s) across lane, no live network or external writes/provider access.
