# Worker messaging and ImageData (section 1)

Runtime fingerprint
`c7819f81e01a68d5ba7d7e5463081a9feee27e6ff45bf1a7684efb5098e632c7`,
runner local-wpt-service-v4 unchanged
`fb5ef05348230de499b8edbd6f6f05dbccf86e19723f54d9bf16c2458ad1d996`.
Native Wasm assets are unchanged. The JS bootstrap is exercised by both
Node and Rust hosts.

- Add the actual realm-local MessageEvent prototype class string for worker,
  page and frame event dispatch. Existing message event fields and source
  authority are unchanged.
- Convert transfer list elements to WebIDL object sequence before performing
  transferable validation. Primitives throw TypeError; duplicate or
  non-transferable objects retain DataCloneError. No partial native detachment.
- ImageData has private realm-owned pixel state and true prototype identity.
  The structured-clone graph preserves the decoded typed-array and backing
  buffer aliases, including nested/duplicate ImageData references. Real
  destination constructor adopts the decoded pixel bytes. The existing
  bounded sRGB / 8-bit RGBA profile is retained; unsupported pixel formats
  are not claimed. Detached or resized pixels cannot be cloned; revalidate
  after author getters before native transfer commit. ImageData itself is
  cloneable, not transferable.

## Measured results

The original direct ImageData case previously timed out because the worker
received a flattened ordinary object with no data getter (confirmed by an
actual worker error: TypeError while writing pixel zero). The new runtime
fixes that cause. All 45 targeted tests passed, including cross-process
queued ImageData worker restore, MessageChannel messaging, type/graph
identity, transfer atomicity, forged receiver rejection, and existing
canvas/worker/frame regressions.

Same original 14-case DedicatedWorkerGlobalScope directory on pinned
stable WPT revision `378208ebc46feee452369329e2c06599f1d27ac8`, with prior
20-second child deadline: 13 pass, zero fail, one timeout (31 observed named
subtests pass). The unmodified nested-array ImageData test now exceeds the
child deadline during its large pixel-check workload. A separate controlled
real worker probe checks every one of its 180,000 pattern bytes and passes;
that is not an upstream WPT pass. Re-running the original official case
with a 120-second child limit (same 128 MiB guest cap) returns a guest error,
not a pass. Separate local diagnostic, using the unchanged original
scripts/harness but not the HTTP runner, observed growth from 16 MiB to
the exact 128 MiB cap and error at 38.13 seconds. At 512 MiB maximum, the
same diagnostic reached 491,716,608 bytes (469 MiB) and explicitly
interrupted at 129.46 seconds. This isolates a harness/resource-bound
gap, not proof of a failed pixel comparison. The upstream harness retains
per-assertion output/stack information; the original test loops over
180,000 individual byte assertions. Keep this case open; do not simply
raise normal runtime limits or silently turn off harness output.
Reentrant resizable-buffer shrink is rejected before transferring an
unrelated buffer (controlled probe).

[Raw official directory report](conformance-reference/image-data-v6-dir.json.gz)
and [extended-deadline error report](conformance-reference/image-data-v6-array-long.json.gz).
SHA-256 of uncompressed JSON respectively:
`513ac00ba1be5dd79e2719ec67c0b288847837336b465db96b820e3fa7a4923a`
and `376d258931bb5e914f516d77eb817901c778412aa801368de6849572b74aad99`.

## Regression and fixed sample

Full `npm test`: **342/342 pass**. Full
`cargo test --release --locked -- --test-threads=1`: **175/175 pass**
(rustc 1.101.0). Selected WPT baseline: 27 files, 100 named subtests pass.
Original CORS no-preflight and response URL window/worker cases again
pass 15/15 and 4/4 per variant; AbortSignal.any both pass 14/14.
Presentation still reaches and fails the real assertion (missing API).
No prior live-site matrix rerun is implied.

Same stable 86-case matrix: unchanged 14 pass, 18 fail, 2 timeout,
50 unsupported, 2 error, 135,573 unrun, 184 passing and 94 failing
observed named subtests. Shared reference: 179 matched pass, 84 fail,
2 timeout, 1,480 error, 176 unsupported, 2,080,262 aligned unrun,
62,141 unmatched/ambiguous, total 2,144,324. Separate directory
results are not added to this overlapping fixed sample. No section 1
checkbox is complete from this increment alone.

[Raw stable ledger](conformance-reference/image-data-v6-ledger.json.gz),
[feature rollup](conformance-reference/image-data-v6-feature-rollup.json.gz)
and [reference profile](conformance-reference/image-data-v6-profile.json).
The individual six shards and targeted regression raw reports are retained
under `conformance-reference/image-data-v6-*.json.gz`. Ledger SHA-256
uncompressed: `67f5bdd892e2f5ee57e98879d49e94b8346dfc964bd75735f2b3adcdd1d80a55`.

Reproduce the local resource diagnostics separately from official
conformance results (the script observes guest memory; it changes neither
the original harness nor test source):

```sh
timeout 120s node test/wpt-image-data-resource-probe.mjs /path/to/stable-wpt 128
timeout 180s node test/wpt-image-data-resource-probe.mjs /path/to/stable-wpt 512
```
