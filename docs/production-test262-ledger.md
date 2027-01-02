# Production Test262 variant ledger

This independent runner supplements, and does not change,
`bench/test262/run.mjs` or the finite proof already in the repository. It
consumes the complete pinned corpus inventory documented in
[production conformance infrastructure](production-conformance-infrastructure.md):
54,111 source tests, 103,970 known mode variants. The exact generated inventory
SHA-256 is locked in `bench/test262/production-lock.json`. A pruned inventory,
a different upstream revision, modified test/harness source, duplicate
results, or mixed report fingerprints are rejected.

## Real execution, honest scope

The runner executes standard Test262 harness includes and the unchanged test
source inside the packaged Stasis guest's native global classic script path
or real module importer. Strict variants get the standard use-strict prefix.
Raw flags preserve the original source and omit normal harness scripts and
strict prefixes; raw+module uses the native module path. Supported Test262
host hooks use actual guest operations: global object, native global eval,
and verified structuredClone buffer detachment. Agent, other realm, and
GC behavior is not faked; unsupported static host hook references and
unknown flags are explicitly classified.

Each attempted variant gets a fresh guest and process with a 128 MiB outer
Wasm guest memory limit, bounded child output, checkpoint count and hard wall
deadline. Actual positive completion, official asynchronous success markers,
unhandled guest rejections, declared feature probes and exact expected guest
constructor identity are checked. Local tracked module fixture loads are
restricted by path, count and bytes. No external request is sent. The
module/async and parse/resolution negative variants that require independent
stage observation, and runtime SyntaxError negatives that cannot distinguish
parse from runtime exceptions, remain explicitly unsupported. Non-module
synchronous runtime-negative non-SyntaxError assertions use exact native
guest constructor comparison; ECMAScript syntax errors are not conflated with
those expected exceptions. The finite prior milestone separately remains
unchanged.

The explicit feature probes cover known targets including Temporal,
iterator helpers, resizable buffers, transfers, Set methods, Promise.withResolvers,
Unicode sets and several primitive host features. Unprobed declared features
are listed on the per-test observation; a pass is actual assertion evidence,
not proof that every metadata feature is covered. Static prerequisite
detection is conservative and can miss dynamic dependencies. The full
production gate still needs actual parse-only and module resolution hooks,
other host realms/agents, and broader official reference comparison.

## Repeatable sharded execution

First obtain the exact Test262 corpus and complete inventory as described in
the [inventory guide](production-conformance-infrastructure.md). Then:

```sh
ROOT=../test262
INV=realworld-results/test262-inventory.json
node --test test/test262-production-policy.test.mjs
node bench/test262/production-suite.mjs --checkout=$ROOT --inventory=$INV \
  --out=realworld-results/test262-production-builtins.json \
  --prefix=test/built-ins/ --shard=0/20 --limit=20 --jobs=3
# Further pages use --offset=N. The complete inventory remains the denominator.
node bench/test262/production-merge.mjs "$INV" \
  realworld-results/test262-production-ledger.json \
  realworld-results/test262-production-builtins.json \
  realworld-results/test262-production-language.json
```

Shard and pagination order use SHA-256 of each stable [path,variant] ID.
Separate reports can be merged only if their pinned inventory, full
runtime source/assets/package fingerprint, runner fingerprint, Node
version, platform and architecture match. Repeated variant IDs are rejected.
All unrun variants remain in the denominator rather than disappearing from
metrics. Pass, fail, timeout, unsupported, error and unrun are disjoint
categories. Any attempted non-pass result yields a nonzero command exit
even if a report was written.

## Observed initial actual ledger

Fixed hash-order sample without filtering results:

| Prefix | Shard | Offset | Attempted | Pass | Fail | Unsupported |
|---|---:|---:|---:|---:|---:|---:|
| test/built-ins/ | 0/20 | 0 | 20 | 11 | 7 | 2 |
| test/language/ | 0/20 | 0 | 20 | 17 | 0 | 3 |
| test/language/comments/hashbang/ | 0/1 | 0 | 24 | 8 | 0 | 16 |
| test/language/comments/hashbang/ | 0/1 | 24 | 11 | 6 | 0 | 5 |
| test/language/module-code/ | 0/5 | 0 | 12 | 10 | 0 | 2 |
| test/annexB/language/comments/single-line-html-close-first-line | 0/1 | 0 | 3 | 3 | 0 | 0 |
| **Total** | | | **90** | **55** | **7** | **28** |

No timeouts or execution errors; 103,880 unrun variants still in denominator.
The full fingerprinted merger accepted all six disjoint actual reports.
Five async success markers, eleven native module passes with four local
fixture requests, nine raw-mode passes, and three actual Annex B raw runtime
negative passes (each threw exactly the expected guest EvalError constructor)
were observed. All seven actual failures exposed missing Temporal
(`ReferenceError: 'Temporal' is not defined` and failed Temporal probe),
not test pruning; this is an objectively sampled substantive runtime gap.
Unsupported variants were blocked on exact stage or missing host hooks such
as agents/createRealm. The hashbang selection covers all 35 known variants
across its two pages, including native raw module evaluation.

Two independent policy unit tests pass. The previous finite Test262 and WPT
regressions were already rerun in the preceding increment; neither their
runner nor any runtime implementation files were changed here.

- upstreamCommit: `3bdf15a6e251c469fea90cc613486b84272785a7`
- inventorySha256: `e3626abe841c6753b56f491654ec7ffd5a3258d5c0b34690db093cc8007ca93f`
- runtimeFingerprint: `42e4c004a22cd4979bed63122d07f3ab04532ea8406cb6d32d3b589a4b3d0ff8`
- runnerFingerprint: `d3a66e19880ac51eb4c879963df33f542036c4cd5bb7e6db4b8ff5663f5b0a2d`
- node: `v24.24.0`
- platform: `linux`
- arch: `x64`
- [Published merged ledger](conformance-reference/test262-production-ledger.json) SHA-256: `ee1b08f8097f572feb819cb98a348f113f0f46215c4cd27f88154a59bde95c29`
