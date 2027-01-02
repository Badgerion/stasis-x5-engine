# Production conformance: independent reference profiles

This is an initial reference-oracle increment of the
[production roadmap](production-web-platform-roadmap.md), not proof that Stasis
matches either browser. WPT case IDs and named assertion IDs are different
denominators. Neither the reference pass count nor a handpicked Stasis shard
can be interpreted as a Stasis-wide passing rate.

The [official wpt.fyi API](https://github.com/web-platform-tests/wpt.fyi/blob/main/api/README.md)
publishes metadata for WPT CI runs and links to raw wptreport JSON. The local
tool `tools/wpt-reference-profile.py` consumes these raw reports (plain JSON or
gzip) or locally generated official `wpt run --log-wptreport` reports.
It requires a matching full upstream revision and product; does not translate
or align different corpus revisions; bounds input size; stores intermediate
data in a temporary SQLite database; and keys cases by exact WPT URL plus
subsuite and assertions by exact case plus name. Repeated results cannot
increase a denominator; conflicting duplicate statuses become AMBIGUOUS.
Only actual PASS (not an expected failure) counts as a passing named assertion.
Both reference test harnesses must finish OK/PASS for a shared assertion.
Whole-case PASS and harness OK are distinct: a harness can finish OK with
failing assertions. The importer never infers an assertion count for cases
with no named subtests.

## Genuine upstream reference evidence

Fetched January 2, 2027 from official public result storage, independently of
Stasis's own selected cases. Raw reports are large generated inputs and are not
vendored. The metadata files retain exact source run IDs and URLs, and the
compact profiles retain input SHA-256 over downloaded gzip files, versions,
case/assertion status counts and comparison totals.

- [Current January 1 WPT pin metadata](conformance-reference/exact-runs.json);
  [exact-pin Chrome report profile](conformance-reference/exact-profile.json).
  Revision `2aa891eb3024f058cba64dd21b947b49320ecafd`, Chrome canary
  162.0.8252.0 (run 5922464195149824, Linux); 130,371 unique case IDs and
  2,287,707 named assertions (2,235,382 PASS). Firefox was unavailable at
  that exact revision via the API; shared reference profile is intentionally
  marked missing, not zero passing or silently substituted.
- [Aligned stable run metadata](conformance-reference/aligned-stable-runs.json);
  [paired stable report profile](conformance-reference/stable-profile.json).
  Exact shared revision `378208ebc46feee452369329e2c06599f1d27ac8`,
  Chrome 159.0.8154.112 (run 5894267609022464) and Firefox 162.0.1
  (run 6233913085919232), Linux stable releases.
  **129,898** common case IDs, 119,724 common completed harness/whole-case
  statuses, 25,335 common whole-case PASS, 2,269,894 common named assertion
  IDs, **2,144,324** shared passing named assertions. One identical duplicate
  named assertion in Firefox was deduplicated; status counts and nonoverlapping
  assertion IDs remain in the profile.
  This older corpus is a separately pinned reference candidate; comparing
  it to a Stasis run at the January 1 pin would be invalid.

Reproduce with the raw report URLs provided in the metadata (download to a
local scratch directory; request `Accept-Encoding: gzip` to preserve the
recorded compressed-byte hash):

```sh
python3 tools/wpt-reference-profile.py \
  --revision 378208ebc46feee452369329e2c06599f1d27ac8 \
  --report chrome=/path/chrome-stable-report.json.gz \
  --report firefox=/path/firefox-stable-report.json.gz \
  --out /path/stable-profile.json
python3 tools/test_wpt_reference_profile.py
```

Initial proof: five importer/crosswalk tests pass (gzip input, conflicting duplicates,
exact revision/product mismatch, missing reference, bounded input), and
three genuine complete upstream reports import successfully. No Stasis
pass rate is emitted. The current January 1 corpus remains valid for independently tracking Stasis
coverage and regression, but has no paired reference denominator yet.

## Same-revision Stasis comparison, first deterministic shards

The paired stable corpus now also has an actual Stasis inventory and bounded
executor run. It is separately locked in
[`wpt-reference-stable-lock.json`](../bench/conformance/wpt-reference-stable-lock.json):
official complete manifest v9 SHA-256
`4bedcc446ad53617424bd0ddfb0a13128eb3343e15b21d2fac367172bd6344bc`,
135,659 case variants and 44,147 support files.

The first predetermined SHA-ordered shard (0/20, offset 0) attempts up to 40
DOM cases and up to 10 each for CSSOM, HTML, Fetch, WebStorage and workers.
Four slots had no eligible case; the actual **86 distinct cases** have
13 pass, 17 fail, 7 timeout, 49 unsupported, 0 execution errors,
**135,573 unrun**. 145 observed subtest assertions passed and 78 failed.
The exact [stable Stasis result ledger](conformance-reference/stable-stasis-ledger.json)
is committed, SHA-256
`eb20601dc964655b28c0a98446d66edc3a5432f5221ae8b588706c7d7456672d`.
The independent earlier [Jan 1 ledger](conformance-reference/jan1-stasis-ledger.json)
has the same runtime and runner fingerprints but different suite identity
and must never be merged with these stable results.

The reference crosswalk validates exact revision and inventory/ledger hash
and counts, then matches only unique default-subsuite testharness URL IDs
and exact named subtest assertions. It does not merge by approximate path,
discard unmatched references, or count pass for missing or incomplete tests.
Of 2,144,324 shared reference-passing named assertions:

| Outcome | Count |
|---|---:|
| Matched Stasis pass | 145 |
| Matched Stasis fail | 72 |
| Stasis case timeout | 20 |
| Unsupported adapter case | 1,684 |
| Aligned but unrun | 2,080,262 |
| Non-testharness, unmatched or ambiguous manifest URL | 62,141 |
| **Raw total** | **2,144,324** |

This is an early **verified lower bound**, not the engine's actual
conformance percentage or an estimate of all remaining outcomes. There
are 2,082,183 aligned default unique testharness named assertions; every
unrun assertion is retained. The raw denominator also retains nonaligned
assertions. Whole-case/reftest/media and reference-absent cases require
separate coverage measures. See
[full comparison profile](conformance-reference/stable-with-stasis-profile.json).

Reproduce using the same checkout and locally downloaded reference reports
(Python 3.11+, Node >=18):

```sh
git init ../wpt-stable
git -C ../wpt-stable remote add origin https://github.com/web-platform-tests/wpt.git
git -C ../wpt-stable fetch --depth=1 origin 378208ebc46feee452369329e2c06599f1d27ac8
git -C ../wpt-stable checkout --detach FETCH_HEAD
(cd ../wpt-stable && ./wpt manifest --rebuild --no-download)
mkdir -p realworld-results
lock=bench/conformance/wpt-reference-stable-lock.json
node bench/conformance/wpt-suite.mjs --lock="$lock" --checkout=../wpt-stable \
  --manifest=../wpt-stable/MANIFEST.json --out=realworld-results/stable-inventory.json --inventory-only
for pair in dom/:dom:40 css/cssom/:cssom:10 html/:html:10 fetch/:fetch:10 webstorage/:storage:10 workers/:workers:10; do
  IFS=: read -r prefix name limit <<EOF_PAIR
$pair
EOF_PAIR
  node bench/conformance/wpt-suite.mjs --lock="$lock" --checkout=../wpt-stable \
    --manifest=../wpt-stable/MANIFEST.json --out="realworld-results/stable-$name.json" \
    --prefix="$prefix" --shard=0/20 --offset=0 --limit="$limit" --timeout-ms=20000
  # Nonzero means at least one non-pass; preserve report.
  test -f "realworld-results/stable-$name.json" || exit 1
done
node bench/conformance/wpt-merge.mjs realworld-results/stable-inventory.json.inventory.json \
  realworld-results/stable-stasis-ledger.json \
  realworld-results/stable-dom.json realworld-results/stable-cssom.json \
  realworld-results/stable-html.json realworld-results/stable-fetch.json \
  realworld-results/stable-storage.json realworld-results/stable-workers.json
# Nonzero is expected from actual non-passes; preserve report.
python3 tools/wpt-reference-profile.py \
  --revision 378208ebc46feee452369329e2c06599f1d27ac8 \
  --report chrome=/path/chrome-stable-report.json.gz \
  --report firefox=/path/firefox-stable-report.json.gz \
  --inventory realworld-results/stable-inventory.json.inventory.json \
  --ledger realworld-results/stable-stasis-ledger.json \
  --out realworld-results/stable-with-stasis-profile.json
```

Both Stasis ledgers contain full runtime fingerprint
`42e4c004a22cd4979bed63122d07f3ab04532ea8406cb6d32d3b589a4b3d0ff8`
and runner fingerprint
`5d38b229b3224d9a577e13777443def25202734266ab9bf239e2ef46fb6b737f`.
No runtime assets or host code changed in this initial inventory increment.
The next implementation priority is the standards test-service/resource loader
and complete context adapters; 49 of 86 attempted stable cases explicitly
require unsupported adapter prerequisites, before attributing them to runtime bugs.
