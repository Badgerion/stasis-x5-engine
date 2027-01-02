# Production conformance: inventory and initial executable ledger

This is the first implementation increment toward the production Web Platform
roadmap, not proof of browser parity. Stasis remains the only runtime. Chromium
and Firefox are independent reference oracles only. No runtime engine code
changed in this increment.

## Full inventory, not selected-test denominator

The official [WPT manifest generator](https://web-platform-tests.org/) at
upstream commit `2aa891eb3024f058cba64dd21b947b49320ecafd` produces manifest
version 9. SHA-256 `ac7e923d3c9699316d1ba7131cd13e6b84bf86b025e9a6b3fa3778f04ae9fc5f`
was reproduced with a second clean rebuild using `--no-download`.
The flattened manifest inventory contains **136,130 manifest case variants**
(URL/realm/variant records, not individual assertions) plus 44,275 support
files excluded from that denominator.

| WPT type | Manifest cases |
|---|---:|
| testharness | 41,935 |
| reftest | 30,478 |
| print-reftest | 468 |
| crashtest | 2,288 |
| manual | 3,045 |
| visual | 2,714 |
| wdspec | 727 |
| aamtest | 301 |
| test262 (WPT-integrated) | 54,174 |
| **Total** | **136,130** |

The independent Test262 corpus pinned at
`3bdf15a6e251c469fea90cc613486b84272785a7` has 54,426 tracked files in
`test/`: 54,111 actual metadata-bearing source tests, 295 named JS fixtures,
20 other resources and zero unclassified JS. Standard strict/sloppy/raw/module
flag expansion yields 103,970 known execution variants (52,551 sloppy, 50,542
strict, 32 raw and 845 module). This independent inventory is NOT added to the
WPT total because WPT includes its own Test262 integration. Neither inventory
alone certifies even one pass. The previously documented finite Test262 runner
continues to be an independent existing result.

## Reproduce

From the Stasis checkout (Node >=18, Python with the dependencies requested
by upstream WPT tooling; Test262 inventory uses PyYAML):

```sh
git init ../wpt
git -C ../wpt remote add origin https://github.com/web-platform-tests/wpt.git
git -C ../wpt fetch --depth=1 origin 2aa891eb3024f058cba64dd21b947b49320ecafd
git -C ../wpt checkout --detach FETCH_HEAD
(cd ../wpt && ./wpt manifest --rebuild --no-download)
mkdir -p realworld-results
node bench/conformance/wpt-suite.mjs --checkout=../wpt \
  --manifest=../wpt/MANIFEST.json --out=realworld-results/wpt-inventory.json \
  --inventory-only
node bench/conformance/wpt-suite.mjs --checkout=../wpt \
  --manifest=../wpt/MANIFEST.json --out=realworld-results/dom-0.json \
  --prefix=dom/ --shard=0/20 --offset=0 --limit=40 --timeout-ms=20000
# Further disjoint pages: same prefix and shard, offset 40, etc.
# Merge disjoint reports:
node bench/conformance/wpt-merge.mjs realworld-results/wpt-inventory.json.inventory.json \
  realworld-results/wpt-ledger.json realworld-results/dom-0.json
npm run test:conformance
node bench/conformance/wpt-subset.mjs
git init ../test262
git -C ../test262 remote add origin https://github.com/tc39/test262.git
git -C ../test262 fetch --depth=1 origin 3bdf15a6e251c469fea90cc613486b84272785a7
git -C ../test262 checkout --detach FETCH_HEAD
python3 bench/test262/inventory.py ../test262 realworld-results/test262-inventory.json
```

A new explicit `--lock=/path/lock.json` may point to a separately recorded
upstream commit, manifest version and complete-manifest SHA-256; changing pins
never silently merges results. Dirty tracked source trees and mismatched raw
manifest hashes are rejected. The selected source Git blob hash is checked.
The separate ignored inventory file preserves every case's official type,
source, URL, metadata, and stable ID. SHA-256(ID) defines shard membership and
within-shard pagination order without sorting failures first. The cap never
silently shrinks the denominator. The ledger distinguishes pass, fail,
timeout, unsupported prerequisite, execution error and unrun; per-type and
per-directory counts reconcile to the exact inventory. Individual *observed*
subtests are counted separately, without inventing the number of assertions in
unrun cases. The merger rejects missing fingerprints, mixed revision, manifest, full
runtime and runner fingerprints, Node version, platform/architecture and duplicate result IDs. Non-pass attempts cause nonzero
exit by design, including for the merged report; inventory-only succeeds.

## Boundaries and remaining implementation

The initial executor uses the genuine packaged Stasis engine in separate
bounded processes, the unchanged upstream testharness.js, and its genuine
completion messages. It shares the existing window/dedicated-worker harness
paths, which are still bounded adapters, not full WPT browser integration.
Simple documents and generated window/dedicated-worker scripts run; variant
substitutions, network/resource loading, unsupported realm types, custom
script dependencies, and other test types are recorded rather than silently
passed. Simple source checks are conservative and are **not proof of complete
dependency detection**. A pass in this adapter is provisional conformance
evidence, not the near-complete platform release gate.

Next engineering targets: official WPT HTTP/HTTPS multi-origin test service;
local script/resource loading and server substitution; browser-control/testdriver
bridge; complete worker realms; reftest and crash executors; complete Test262
variant execution including host hooks and raw semantics; paired reference
assertion matching; then generic fixes ranked by measured failures. Genuine
network, media/GPU, permissions and production app readiness stay separate
roadmap bodies. Report direct counts of unrun and unsupported cases, never
count an unavailable browser feature as an excluded denominator after seeing
its result.


## Observed initial baseline

Initial report-schema baseline: actual fixed, hash-ordered, disjoint sample across six directories, with
no failures removed. This measures the first bounded adapter (not full WPT
browser integration). In each selection, offset is zero and timeout is
20,000 ms; the test type is not filtered.

| Directory | Shard | Attempted | Pass | Fail | Timeout | Unsupported | Error |
|---|---:|---:|---:|---:|---:|---:|---:|
| dom/ | 0/20 | 40 | 8 | 9 | 2 | 21 | 0 |
| css/cssom/ | 0/5 | 10 | 0 | 5 | 0 | 4 | 1 |
| fetch/api/ | 0/5 | 10 | 1 | 1 | 0 | 6 | 2 |
| storage/ | 0/5 | 10 | 0 | 0 | 0 | 10 | 0 |
| workers/ | 0/5 | 10 | 0 | 3 | 0 | 6 | 1 |
| html/semantics/ | 0/5 | 10 | 1 | 1 | 1 | 7 | 0 |
| **Merged** | | **90** | **10** | **19** | **3** | **54** | **4** |

The full merged ledger retains **136,040 unrun** cases, with 172 observed
passing and 98 observed failing individual subtests (270 observed).
Unsupported means this adapter did not fulfill a known prerequisite, not
an assertion failure. Errors are execution/runner failures rather than a pass.
The original hand-selected WPT regression still passes all 100 assertions in
27 files. The existing Test262 target milestone rerun reports 399 pass, one
known host import-attribute-policy fail and eight predetermined skips of 408
variants; its report-only exit status is deliberately not a conformance pass.
The initial inventory unit tests passed 2/2; the final fingerprint revision has four passing tests. No runtime artifact or prior engine
feature was modified. Exact guest SHA-256:
`2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`;
bootstrap SHA-256:
`c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`.
Node v24.24.0.

Observed artifact digests (generated locally; upstream sources and
full test outputs not redistributed in this repository):

- `wpt-stage1-ledger.json`: `543e9382df12db2ec415ee05049fdd0671a77632007804f19f39e67a96f42a94`
- `test262-inventory.json`: `e3626abe841c6753b56f491654ec7ffd5a3258d5c0b34690db093cc8007ca93f`
- `test262-stage1-regression.json`: `51bc49d2267876a2d697e6d49806251974521b7fdf140a5579e42e7111f0c7bf`
- `wpt-subset-regression.jsonl`: `f04c71ae5bf8d9257a6351198ba0bcf3d0fff7bec1e516dfac0a304363a0765f`


Observed failures are a measurable backlog, including nested :not(:has())
selector behavior, namespace selection, insertAdjacentText exceptions, CSSOM
serialization and new Observable behavior. Storage sample currently has no
runnable cases in this bounded adapter; adding the full WPT service and realm
bridge takes priority over interpreting its unsupported count as an engine
failure. The test type and precise reasons are retained for diagnosis.

## Full-fingerprint report revision

The preceding 90-case ledger used the initial artifact-only identity
(guest binary and bootstrap); it is historical baseline evidence, not
eligible to merge into the final stricter report schema. The final merger
requires full deterministic sorted path+content hashes of every src/assets
file, package manifest and lock, plus the four WPT runner modules. Missing
fingerprints and mixed identities are rejected (tested against the earlier
ledger). This makes report aggregation sensitive to changes in layout,
worker, transport or other runtime source, not only guest.wasm. It does not
claim to fingerprint a host kernel, installed dependency binary or network
condition. Platform/architecture and Node version are separate mandatory
identity checks.

The final schema was independently executed with the same pinned upstream
corpus, explicit alternate lock argument for the inventory, DOM shard 0/20
offset 0 limit 10, and CSSOM shard 0/5 offset 0 limit 5. The two
nonoverlapping reports were genuinely merged.

**136,130 total:** 1 pass, 4 fail, 1 timeout, 8 unsupported, 1 errors, 136,115 unrun. Observed assertions: 8 pass, 9 fail, 0 timeout, 0 not run, 0 failed prerequisites, 0 unknown.

- Full runtime fingerprint: `42e4c004a22cd4979bed63122d07f3ab04532ea8406cb6d32d3b589a4b3d0ff8`
- Runner fingerprint: `5d38b229b3224d9a577e13777443def25202734266ab9bf239e2ef46fb6b737f`
- Exact ledger SHA-256: `e5bc3cd3974204bc15f4f66da4adb9b1bf3302236cbc9f281fec2ac91ff7b5f8`
- Four inventory/classification/fingerprint unit tests pass.
- Earlier underspecified ledger rejected by the strict merger.

The wider initial sampling remains useful to identify adapter blockers,
and can be rerun with the final strict identity for aggregation.
