# Exact stage-four controlled resource and restoration checks

Runtime: frozen `7824463956501a8828fb7a05593fb77eea914f28`;
guest Wasm `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`,
guest.js `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`,
workers.js `dc0cfad4b9979851ddf30a31031a96202a4ede09676e45a2ab5ac6a340a73371`.
Node v24.24.0, Linux x64. Shared host heavily contended by independent app gates and builds; timings observed, not SLA or causal performance comparison.

```sh
STASIS_LOAD_SESSIONS=12 STASIS_LOAD_CONCURRENCY=3 timeout 600s node bench/multi-session.mjs
timeout 300s node bench/benchmark.mjs
```

Both exited zero. The actual Vue production distribution fixture (67,631B bundle) executed 12 tenants, 12 independent cold processes, 24/24 pooled hits, no misses/fallbacks or outstanding checkouts. All twelve snapshots are genuine page diffs, all 12 guests exactly 16,777,216B; three retained instances total 50,331,648B. Exact private state, DOM and model identity, wrong-tenant completion denial, no replay, once-only lease completion, and real click/geometry verified.

| Metric | Median | p95 |
|---|---:|---:|
| Warm fork | 780.74 ms | 2108.31 ms |
| App boot / lease | 162.59 ms | 549.56 ms |
| Delta freeze | 367.01 ms | 1575.88 ms |
| Full freeze | 1951.70 ms | 4500.53 ms |
| Warm restore | 444.21 ms | 884.60 ms |
| Fresh process restore engine operation | 1442.05 ms | 3276.21 ms |
| Cold end-to-end | 2437.75 ms | 5947.20 ms |
| Actual delta bytes | 732,241 | 743,006 |
| Actual full bytes | 2,501,309 | 2,504,678 |

Shared base bytes 2,375,361; total 12 diffs 8,819,917B, full images 30,025,645B. Sampled peak process RSS 337,920,000B, not guest cap. Benchmark small tab: 133/4096 dirty pages, 12,630B diff, restored DOM verified. Five-MiB guest state expands to 4,816 pages with actual full-sized snapshot 3,725,242B; rebase threshold stores a full 5,792,186B image. Browser comparison not available: local Chromium installation missing executable; no performance claim against Chrome. These are controlled workloads, not actual million-tab measurements. No external traffic.

## Exact final capture-data amendment rerun

After separating trusted frame code from captured document data, both commands above again exited zero on `4f124c57c54177c3eabcf04ede012d69e4213293`, same guest Wasm and workers.js `afefe5bc4c5b50789d48fc1f8212152b02fa012dfad87770d5b2fcacd6223afb`. Again all twelve Vue tenants, twelve fresh OS restores, 24/24 pool hits, zero misses/fallbacks/checked-out instances at completion, all guests 16,777,216B and retained memory 50,331,648B. Shared base 2,380,526B; total 12 actual deltas 8,907,337B, full images 30,124,927B. Warm restore median 391.81ms / p95 1656.20ms; fresh process restore median 926.04ms / p95 4721.27ms. Sampled peak process RSS 349,282,304B. Small tab 130/4096 dirty pages, actual diff 12,564B and DOM verified; 5 MiB page-like allocation expands to 4,816 pages, 3,728,865B full-sized image, rebase 5,773,379B. Timings remain shared-host observations, not performance comparison.
