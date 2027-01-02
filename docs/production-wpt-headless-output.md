# Scalable WPT harness output profile

Section 1, runner-only increment. Runtime remains exactly PR #45:
`c7819f81e01a68d5ba7d7e5463081a9feee27e6ff45bf1a7684efb5098e632c7`.
Runner fingerprint `5d1ce0d14c7e01fe2d1716bde683f959c2bde58e00a609f340865b9451ecf68e`.
Stable WPT pin `378208ebc46feee452369329e2c06599f1d27ac8`, 135,659 cases.

## Separate configuration, not a different test

The preceding original ImageData array test exhausted the 128 MiB guest
limit at extended wall time; the unchanged harness separately reached
469 MiB before an execution interrupt under a 512 MiB cap. The pinned
upstream testharness supports the public `setup({output:false})` option:
it disables visual reporting and per-assertion output/stack records, not
the assertion implementation or named test completion/error statuses.
The runner now exposes that configuration explicitly with
`--harness-output=off` for the local service only. It calls the original
public setup API immediately after the actual top-level window harness
loads and before author scripts. It does not rewrite, replace, or
monkeypatch the harness, tests, assertion functions, loopbacks, worker
source or runtime. Child harnesses retain their existing configuration;
an author's later setup call can override the requested option. The
default service mode remains unchanged.

The resulting `local-wpt-service-v4-headless-output-v1` profile has its
own ledger and explicit requested output metadata. The merger checks
report/config identity and rejects mixed profiles, even when runtime,
runner, and selected cases match. Both profiles report official named
test/subtest statuses; per-call assert records (new optional diagnostic
count) are not named subtest counts. A separate comparison tool requires
identical identities and case IDs and preserves changed verdicts without
merging profiles. It distinguishes verdict status from dynamic message
text.

## Paired genuine upstream evidence

Same original 14-case DedicatedWorkerGlobalScope directory, same exact
source, real WPT service, 20-second per-child wall deadline, same
128 MiB guest cap. Default output: 13 pass, 1 timeout; 31 named
subtests pass. Headless output: **14 pass, zero failures, zero timeouts**;
32 named subtests pass, including the original nested-array ImageData
test with all 180,000 pixel-byte checks. All 13 previously resolved
case/named verdicts are identical. Comparable parent harness assert
records drop from 41 to zero; the completed missing case is genuine WPT
in this explicit profile, not retroactively a pass in the default mode.

Paired fixed 86-case matrix: both modes have 14 pass, 18 fail, 2 timeout,
50 unsupported, 2 error and 135,573 unrun; 184 passing and 94 failing
observed named subtests. All 86 case and named **statuses** are identical.
85 exact verdicts including message text match; one existing
Event-timestamp-high-resolution failure differs only in timestamp
values in its error messages. 1,538 parent harness assert records across
32 comparable completed cases drop to zero. Shared reference outcomes
are unchanged: 179 matched pass, 84 fail, 2 timeout, 1,480 error,
176 unsupported, 2,080,262 aligned unrun, 62,141 unmatched/ambiguous.
Actual CORS/response URL/AbortSignal variants match exact prior verdicts
(15/15, 4/4, 14/14 in each realm); the Presentation sandbox test still
fails its genuine assertion. Controlled parity fixture implements a
passing loop, deliberate failed equality, thrown exception, and cleanup
harness error. Verdicts and failure messages match in both modes;
per-call records disappear. Author override restores the record count.
Negative outcomes do not get silently converted to passes.

## Independent global diagnostic sample

To expand beyond the existing stratified fixed sample, selected the first
128 IDs of the complete stable manifest in the runner's documented
SHA-256 case-ID order, no prefix, no category filtering, a single shard.
Results: 4 pass, 11 fail, 4 timeout, 108 unsupported, 1 error,
135,531 unrun. 30 named subtests pass and 74 fail. Of 108 unsupported,
84 are non-testharness executor categories (50 WPT-embedded Test262, 27
reftest, 2 visual, 2 crash, 2 manual, 1 WebDriver); 24 are ordinary
testharness prerequisites. The largest ordinary unsupported cluster is
13 cases requiring dynamic document/resource navigation. Other measured
failures include CSS value grammar/animation and worker IndexedDB;
the WPT-embedded Test262 category is not the separate standalone Test262
inventory. On the separate shared reference comparison: 9 matched pass,
68 fail, 15 timeout, 28 error, 946 unsupported, 2,081,117 aligned
unrun, 62,141 unmatched/ambiguous. Retain all categories; the sample
is not a platform pass-rate estimate, does not replace the fixed sample,
and is not added to it. No additional section 1 checkbox is completed.

## Verification and artifacts

11 runner/inventory tests, 8 reference/feature Python tests, controlled
headless negative/override fixture, controlled worker and frame fixtures,
all 27 selected WPT files (100 named subtests) pass. No engine file
changed, so prior 342 JavaScript and 175 Rust tests on the exact runtime
remain valid; not represented as newly rerun.

```sh
npm ci
node --test test/wpt-service.test.mjs test/conformance-inventory.test.mjs
node test/wpt-headless-output-fixture.mjs /path/to/stable-wpt
bench/conformance/wpt-local-service.sh /path/to/stable-wpt \
 --lock=bench/conformance/wpt-reference-stable-lock.json \
 --harness-output=off --out=/tmp/headless-dir.json \
 --prefix=workers/interfaces/DedicatedWorkerGlobalScope/ --limit=30
# Run the same command without --harness-output=off for default mode.
node bench/conformance/wpt-output-comparison.mjs /tmp/default-dir.json /tmp/headless-dir.json /tmp/compare.json
# Global sample: use --prefix= --shard=0/1 --offset=0 --limit=128.
```

- [Paired directory diagnostic](conformance-reference/headless-v7-dir-comparison.json):
  [default](conformance-reference/headless-v7-default-dir.json.gz),
  [headless](conformance-reference/headless-v7-off-dir.json.gz).
- [Paired fixed matrix verdict comparison](conformance-reference/headless-v7-ledger-comparison.json):
  [default ledger](conformance-reference/headless-v7-default-ledger.json.gz),
  [headless ledger](conformance-reference/headless-v7-off-ledger.json.gz),
  [default reference](conformance-reference/headless-v7-default-profile.json),
  [headless reference](conformance-reference/headless-v7-off-profile.json).
  The ledgers retain all source shard selections and case results.
- [Independent global sample](conformance-reference/headless-v7-global128.json.gz),
  [global feature rollup](conformance-reference/headless-v7-global128-feature-rollup.json.gz),
  [global reference](conformance-reference/headless-v7-global128-profile.json).
- Raw targeted paired regression reports and comparisons are in
  `conformance-reference/headless-v7-*.json[.gz]`.

SHA-256 of uncompressed JSON for the headless directory:
`ab0c8e13bae3f503d6c090acac52c4911441b217612c9d66165535647c9b057e`;
headless fixed ledger:
`a4f965b10ff93e1f398410b4fcdcd3eebe669934fc5c34fdaf36f579bd298f15`;
global sample:
`3539cd52f542d35bfa64785b66a50f7f6445c5d18faad0fcc56405acca1e159f`.
