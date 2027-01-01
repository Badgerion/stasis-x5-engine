# Stage1 exact before/after bounded resource comparison

One serialized baseline then stage1 run, Node v24.24.0, Linux x64 on the
same shared development machine (9 visible logical CPUs). This is not a
production SLA, throughput fleet benchmark, idle-machine comparison or
browser-to-browser speed test. Other engineering activity contended for
the shared host; timings vary, and no causal speed claim follows from a
single ordered run. Guest linear memory and snapshot byte lengths are
observed exact size measurements for these workloads. Process RSS is
sampled and noisy, not a hard guest limit.

## Exact inputs and commands

| Image | Released baseline | Stage1 candidate |
|---|---|---|
| commit | `8b76b7d4967c819c4b7b014d73d0078f7b28bdf7` | `26ab01f2472366d75923959f5dc7f36139c32628` |
| guest Wasm SHA256 | `1843ac9a6db36a7ecc688080448f1bd2697c0c20bdfdc576d626ce40739cff90` | `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b` |
| guest JS SHA256 | `039380c12853616e10ab113c1eaa004bc82d8fbc1c6e21e299742e78b4ebd05a` | `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4` |
| layout SHA256 | `6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278` | `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab` |

Frozen copies of both actual runtime images were supplied the same
unchanged harness and pinned already installed local dependencies: actual
Vue 3.5.48 production JS bundle, esbuild 0.28.2, identical package lock
SHA256 `0e8a2714a2cb92b72cd171cc6f6ae5e033d4ea1b4955d6f920f4dff9c434c789`.
No external traffic was needed (Vue's synthetic same-origin broker is part
of the existing controlled fixture). Tests ran in this order, no overlapping
benchmark invocations:

```sh
# Repeat in each exact checkout, using its own pinned npm dependencies:
STASIS_LOAD_SESSIONS=12 STASIS_LOAD_CONCURRENCY=3 timeout 600s node bench/multi-session.mjs
timeout 300s node bench/benchmark.mjs
timeout 300s node --test --test-concurrency=1 test/host-session.test.mjs
```

Harness SHA256s identical on both:
`bench/multi-session.mjs` `0230bef75ace59799d403cfeca32b46585eefc98453f327f935fcaeba6eba327`;
`bench/benchmark.mjs` `29c50292e3fc01f8ead10e87eef650bfbc4c426da057f917b983cd3d7438853e`;
`test/host-session.test.mjs` `90f91b5c6009b0d40670e9fab178a045d91c2d3e6752473ed9399200d85002ab`.
Entire pair ran 2027-01-01 22:49:01 to 22:53:34 UTC; all six commands exit 0.

## Actual Vue production distribution multi-session fixture

The benchmark compiles the same controlled Vue counter application with its
actual production distribution (both bundles 67,631 bytes). This is a
genuine framework workload using a synthetic local data broker, not a
new external public Vue website test. Twelve distinct tenants, three
concurrently checked-out guests per batch; not 3 parallel CPU threads.
Every tenant boots, mutates state/DOM geometry, leases a pending GET, saves
both a shared-base diff and a full checkpoint, restores the diff in reverse
order through the pool, and also restores its full checkpoint in a new
OS process. It checks the original button identity, tenant-specific private
closure/guest secret/localStorage, that the leased request is not replayed,
wrong tenant completion rejection and once-only correct completion, plus
a new real Vue click and resulting geometry.

Both images passed all 12 tenants, all 12 new-process restores, 24/24 pooled
checkouts/restores were hits, no misses or fallbacks and no outstanding
checkouts. All 12 differential snapshots in both images were actual
page diffs.

| Measured operation | Baseline median / p95 | Stage1 median / p95 |
|---|---:|---:|
| Warm pooled fork (ms) | 204.06 / 778.12 | 184.63 / 1262.67 |
| App boot / initial interactions / lease (ms) | 226.91 / 475.81 | 157.35 / 516.57 |
| Diff freeze (ms) | 265.92 / 877.17 | 253.36 / 1748.20 |
| Full freeze (ms) | 981.92 / 4011.38 | 914.35 / 2624.25 |
| Warm diff restore (ms) | 271.00 / 593.43 | 166.90 / 973.59 |
| Warm restored action/checks (ms) | 25.15 / 150.16 | 16.20 / 105.41 |
| New-process full restore engine operation (ms) | 508.74 / 1908.81 | 554.14 / 1462.05 |
| New-process post-restore actions (ms) | 196.11 / 418.12 | 253.09 / 3233.68 |
| Cold end-to-end subprocess launch + checks (ms) | 1040.82 / 3000.85 | 2387.75 / 4822.09 |
| Diff snapshot (bytes) | 817,045 / 817,875 | 737,587 / 747,565 |
| Full snapshot (bytes) | 1,853,854 / 1,854,227 | 1,928,716 / 1,930,835 |

Nearest-rank p95 equals the maximum with 12 observations; no tail latency
distribution claim is made. Stage1 median diff bytes fell 9.7%, median
full snapshot bytes rose 4.0%. Both report exactly 16 MiB linear memory
per guest; three-slot pool guest memory estimate 48 MiB in either image.

| Aggregate observed bytes | Baseline | Stage1 |
|---|---:|---:|
| Shared captured base | 1,743,233 | 1,803,481 |
| 12 diff snapshots | 9,804,595 | 8,874,945 |
| Diffs + one base | 11,547,828 | 10,678,426 |
| 12 independent full snapshots | 22,244,832 | 23,151,400 |
| Stored-byte saving versus 12 full snapshots | 48.09% | 53.88% |
| Sampled peak host RSS | 328,048,640 | 319,741,952 |
| Cold child median sampled peak RSS | 137,793,536 | 136,298,496 |
| Cold child p95 sampled peak RSS | 157,134,848 | 140,845,056 |

Base creation observed 1,423 ms vs 9,693 ms, warmup 182 vs 429 ms,
first workload freeze batch wall 26,951 vs 25,746 ms, warm restore batch
2,162 vs 2,152 ms. The stage1 cold end-to-end median was slower in this
run (+129%), while engine-only median was +8.9% and p95 lower. Shared
machine contention and start costs preclude attribution or a performance
regression/speedup guarantee. Whole process RSS includes V8, Wasm,
snapshot/buffer allocation and compiler overhead, not just guest heap.

Raw observed JSON:
[baseline](benchmarks/stage1-comparison-baseline-vue12.json),
[stage1](benchmarks/stage1-comparison-after-vue12.json).
No actual tenant secrets are captured: fixture tokens are synthetic.

## Deterministic synthetic snapshot control

Both images ran the unchanged `bench/benchmark.mjs`: small button/counter,
same seeded approximately 5 MiB structured state, and large synthetic
rebase. Both report `dom-ok` on the restored control and default large
rebase snapshot kind `full`. This benchmark's restored-state check is only
a DOM existence control; the Vue test supplies stronger interactive and
identity assertions.

| Measurement | Baseline | Stage1 |
|---|---:|---:|
| Shared base bytes | 1,743,230 | 1,803,472 |
| Small linear memory bytes (4 KiB pages) | 16,777,216 | 16,777,216 |
| Small dirty pages | 161 | 175 |
| Small diff bytes | 15,911 | 16,649 |
| Small full snapshot (KiB, rounded by harness) | 1701.6 | 1765.1 |
| Small observed restore (ms, base+diff) | 123.8 | 133.4 |
| 5 MiB-state linear memory bytes (4 KiB pages) | 16,777,216 | 17,432,576 |
| 5 MiB-state reported dirty/total pages | 2715/4096 | 4256/4256 |
| Explicit no-rebase snapshot bytes | 3,921,903 | 3,236,881 |
| 5 MiB-state full snapshot (KiB, rounded) | 3111.6 | 3161.0 |
| 5 MiB-state observed restore (ms) | 261.5 | 1132.1 |
| Large default full rebase bytes | 5,113,318 | 5,132,600 |

The stage1 5 MiB synthetic state exceeded the original 16 MiB base image
by 655,360 bytes. The actual `snapshot({rebase:false})` implementation
necessarily falls back to a **full** snapshot if guest memory length
differs from the base, even with rebase disabled. Its 3,236,881-byte
result is **not** a smaller differential snapshot comparison, despite
the legacy benchmark's `tabDiffBytes` field name. Both snapshot methods
for stage1 reported the same rounded 3161.0 KiB. Thus the genuine small
diff grew 4.6% and the larger synthetic state crossed a heap expansion
boundary. The raw benchmark's million-tab numbers are simple byte
projections; no million-session run or scale guarantee is claimed.

Raw observations:
[baseline](benchmarks/stage1-comparison-baseline-synthetic.json),
[stage1](benchmarks/stage1-comparison-after-synthetic.json).

## Hard admission / deadline / isolation controls

Exact existing Node host-session suite: **11/11 pass on each image** (51.674s
baseline, 51.038s stage1), no skip/failure. This verifies the supervisor
can kill a noncooperative trusted host callback/source Native Wasm loop,
bound startup and operation deadlines, reserve active slots through
observed process exit, retire crashed/trapped or uncertain state, reject
oversized request/response IPC, rebuild a trusted NetworkPolicy without
implicit network access, reject reentrant/concurrent operations, retain
a separate unaffected tenant during another tenant's deadline, and
restore an earlier guest checkpoint in a new process. The separate
two-tenant heap cap test denies a 32 MiB allocation in a 16 MiB admitted
guest, allows it in a 64 MiB admitted guest, and rejects restoring the
expanded snapshot into the 16 MiB cap.

| Admission / isolation fixture | Baseline | Stage1 |
|---|---:|---:|
| Enforced small cap (bytes) | 16,777,216 | 16,777,216 |
| Enforced larger cap (bytes) | 67,108,864 | 67,108,864 |
| Exact larger admitted memory after 32 MiB allocation | 46,399,488 | 46,727,168 |
| Larger admitted snapshot bytes | 1,744,534 | 1,816,191 |
| Two-tenant deadline fixture snapshot bytes | 1,763,785 | 1,815,790 |
| Configured concurrent isolation operation deadline | 10,000 ms | 10,000 ms |

The 2-second wall deadline checks require a supervisor-issued SIGKILL on
Unix, and the startup deadline fixture uses 800 ms. These are bounded
host-policy tests, not a hard RSS ceiling for V8, a guarantee of exact OS
wall scheduling, or an OS-level sandbox/security proof. No Rust suite or
separate public-app regression is implied here.

Local host-session result log SHA256:
baseline `20430dd9fa04f7ee2fa3081922d5b5c3b62dbdac1a494dcc2596260c39a52e5f`;
stage1 `01df1e934453126bb464fa3c21e55bd7b84f48bbe6a64e8f5914a822ccaeb845`.
