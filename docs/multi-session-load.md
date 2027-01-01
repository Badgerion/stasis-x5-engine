# Production Vue multi-session load and browser behavior control

## Reproduce

From the repository root with its pinned development dependencies installed:

```sh
node bench/multi-session.mjs
# Optional reduced smoke:
STASIS_LOAD_SESSIONS=3 STASIS_LOAD_CONCURRENCY=3 node bench/multi-session.mjs
```

The benchmark uses the actual pinned Vue 3.5.48 production distribution
(67,631-byte browser bundle), the existing framework-resume test's reactive
counter, live-layout width and asynchronous fetch fixture, and the default
packaged portable layout runtime. There are 12 independent sessions with
3 concurrently checked-out engines per batch. Each session has a distinct
host closure, guest secret, localStorage token and durable NetworkPolicy
scope. Each creates its own reactive state, varies the count from one to
six, leases one synthetic same-origin GET, and freezes before the response.

The benchmark saves a full checkpoint and a page-differential checkpoint for
each tenant against one shared bootstrapped base. It then restores the
differential checkpoints in reverse order, through the same warm pool. It
also restores every full snapshot in a **separate new OS process**. No
external network traffic is required: the trusted host broker supplies only
the deterministic fixture response. Every recovery verifies the original
button identity, layout, private reactive count and tenant token before the
response; checks that a request is still leased and isn't replayed; attempts
and must reject completion with the wrong tenant scope; completes exactly
once; confirms the tenant-specific result; then performs another real Vue
click and verifies the changed count and geometry. Fresh fork state must
be clean across pooled reuse. All assertions must pass before JSON output.

This is a bounded in-process batch load, not 3 parallel CPU threads, a
large fleet, a serverless platform capacity benchmark or a generic hostile
tenant security proof. The snapshots contain tenant state so callers must
still enforce access control and storage encryption. The p95 is nearest
rank and equals the maximum with 12 observations. Timing includes host
contention; the bench was run alongside other engineering checks and is not
an idle-machine SLA.

## Measured result

Exact public PR21 candidate: `9047cd79e51d647e8c8bd0427e4800743c551301`,
Linux x64 / Node v24.24.0. A 3-session smoke and the 12-session default run
passed. Raw default run: [multi-session-9047cd7.json](benchmarks/multi-session-9047cd7.json).

| Operation | Median | p95 |
|---|---:|---:|
| Warm pooled fork | 86.16 ms | 257.92 ms |
| App boot + initial actions / fetch lease | 100.65 ms | 512.65 ms |
| Diff freeze | 301.56 ms | 2,020.52 ms |
| Full freeze | 429.88 ms | 1,837.89 ms |
| Warm pooled diff restore | 145.19 ms | 335.21 ms |
| Post-warm-restore action and policy checks | 19.51 ms | 50.35 ms |
| Cold process full restore, engine operation only | 548.59 ms | 1,991.81 ms |
| Cold post-restore action and policy checks | 219.51 ms | 679.72 ms |
| Cold end-to-end subprocess (including launch and checks) | 1,462.66 ms | 2,891.43 ms |
| Diff snapshot bytes | 797,197 | 797,853 |
| Full snapshot bytes | 1,465,478 | 1,467,609 |

All 12 differential checkpoints were genuine page diffs. Total full
checkpoint bytes: 17,587,393. Total differential bytes: 9,567,232, or
10,932,068 including the 1,364,836-byte shared base (37.8% less storage than
12 independent full snapshots). Guest linear memory was 16 MiB each,
48 MiB for the pool of 3. Whole Node process sampled RSS: 39.9 MiB before
base/pool, 140.2 MiB after warmup, 242.2 MiB after freeze, 249.6 MiB
after warm restore, 280.9 MiB peak observed (OS process max RSS
281.9 MiB). Cold child sampled peak RSS median 140.0 MiB, p95 142.0 MiB.
Process RSS includes Node/V8, Wasm, snapshots, base data and compiler
overhead; it is not simply guest heap memory.

Creating the shared base took 1,024 ms, pool warmup 138 ms. The 12
sessions' fork/boot/interaction/two-checkpoint workload took 18,035 ms;
the entire warm-restore and subsequent interaction batch took 1,326 ms.
All 24 pooled checkouts/restores were hits; 0 misses and 0 fallbacks.
Three idle instances, no checked-out instances at end. All 12 independently
launched subprocesses passed the same scope/identity/continuation checks.

## Conventional Chrome behavioral control

The local Chromium launcher existed but its binary was absent
(`/usr/lib/chromium/chromium: not found`); no same-host browser timing or
memory comparison was possible. A **separate real cloud Chrome** session
was available and was used directly on the official built public
[Backbone TodoMVC](https://todomvc.com/examples/backbone/dist/), matching
the Stasis application's separate strict gate:

1. Input and Enter created “Stasis local first task”; one item remained.
2. The actual Active link navigated to `#/active`.
3. Clicking the row's checkbox removed it from the Active list; zero
   items remained.
4. The Completed link navigated to `#/completed` and showed the first
   checked row.
5. All navigated to `#/`; the second input and Enter created “Stasis local
   second task”.
6. Final accessibility state showed the first row checked, second row
   unchecked, and one item left, matching Stasis's recorded observable
   behavior.

This is a genuine conventional-browser UI control for one live app
workflow. Chrome did not perform a process checkpoint/restore; it stayed
alive through the workflow. The remote host differs from the Stasis
benchmark host, so these results establish behavioral agreement only,
not an apples-to-apples speed, RSS, or full browser-parity claim.
