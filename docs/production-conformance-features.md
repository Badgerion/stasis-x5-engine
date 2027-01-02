# Production conformance: maintained feature coverage rollups

This Section 1 increment maps both complete pinned WPT inventories to the
**actual upstream WEB_FEATURES metadata**, and the complete independent
Test262 variants to official language-feature labels. It does not infer
features from filenames or silently drop unmapped cases.

The original WPT tool `./wpt web-features-manifest` from each respective
pinned checkout generated the official version-1
`WEB_FEATURES_MANIFEST.json` using its maintained feature metadata.
The new `tools/conformance-feature-rollup.py` crosswalks exact case URLs
to unique case IDs, and exact Test262 source/mode IDs to metadata features.
The per-feature pass/fail/timeout/error/unsupported/unrun rollup consumes
the exact result ledger, preserving unrun cases. Feature memberships can
overlap, so rows must not be added into a platform denominator. Unknown/
ambiguous URL associations and cases without metadata remain separate.
The lock files bind revision, manifest, full inventory and feature map
SHA-256 values and reject cross-revision/pruned substitutions.

| Pinned suite | Complete case/variant inventory | Features | Mapped/labeled unique | Unmapped/unlabeled |
|---|---:|---:|---:|---:|
| WPT Jan 1 | 136,130 | 880 | 61,286 | 74,844 |
| WPT stable reference pin | 135,659 | 880 | 61,091 | 74,568 |
| Test262 independent | 103,970 | 199 | 69,249 | 34,721 |

For both WPT pins, zero official feature URLs were unknown or ambiguous
against the respective full manifest. Unmapped cases include the WPT
integrated Test262 inventory and tests for which upstream metadata does
not specify a feature. This is a complete accounting of the mapping, **not**
100% feature labeling or a conformance passing rate.

Published exact results:

- [Jan 1 WPT feature report](conformance-reference/wpt-jan1-feature-rollup.json),
  anchored to the exact 15-case Jan 1 source ledger.
- [Stable WPT feature report](conformance-reference/wpt-stable-feature-rollup.json),
  anchored to the specific 86-case official HTTP(S) service ledger.
- [Independent Test262 feature report](conformance-reference/test262-feature-rollup.json),
  anchored to the exact 90-variant production ledger. The metadata identifies
  **13,562 Temporal variants**; seven attempted Temporal variants failed,
  and 13,555 remain unrun. This supplies a real, quantified candidate
  implementation cluster, not a claim every Temporal test fails.

## Reproduction

Acquire the previously pinned clean WPT checkouts and complete manifest
inventories using [the inventory guide](production-conformance-infrastructure.md)
and [stable reference guide](production-reference-profile.md). Then generate
the feature map using each upstream checkout's official tool:

```sh
(cd ../wpt-stable && ./wpt web-features-manifest --path=WEB_FEATURES_MANIFEST.json)
(cd ../wpt-jan1 && ./wpt web-features-manifest --path=WEB_FEATURES_MANIFEST.json)
python3 tools/conformance-feature-rollup.py wpt \
  --inventory /path/stable-inventory.json.inventory.json \
  --features ../wpt-stable/WEB_FEATURES_MANIFEST.json \
  --ledger docs/conformance-reference/service-stable-ledger.json \
  --out /path/wpt-stable-feature-rollup.json
python3 tools/conformance-feature-rollup.py wpt \
  --inventory /path/jan1-inventory.json.inventory.json \
  --features ../wpt-jan1/WEB_FEATURES_MANIFEST.json \
  --ledger docs/conformance-reference/jan1-stasis-ledger.json \
  --out /path/wpt-jan1-feature-rollup.json
python3 tools/conformance-feature-rollup.py test262 \
  --inventory /path/test262-inventory.json \
  --ledger docs/conformance-reference/test262-production-ledger.json \
  --out /path/test262-feature-rollup.json
python3 tools/test_conformance_feature_rollup.py
```

The compact machine-readable reports are byte-reproducible using these
exact generated inputs. The full WPT feature map SHA-256 is
`9e7ec5ba69c83ae21cb14b62e0b41f2e6bae30e3ff138bde0d3279914b0c5c25`
for Jan 1 and
`b22a8ff08a40fbb36b751f116fc321d6d02746a8958161c92313f7891b2b65d8`
for stable. See [the revision locks](../bench/conformance/wpt-feature-locks.json)
for complete inventory hashes. The generated report SHA-256 values:
Jan 1 `7cad8c00b5e6bfc826ed35b23cd99729a112f63e798d4bdf9037138317e59694`,
stable `b8d6b61bd6574cb8e96aeb3bb9a5673c68b6ec6fba7ef514367a032c81b56ec6`,
Test262 `1c79d3890dda145160f528d3130a8f8fc63cbb8214cd3a315589b8eec5062f88`.

Three rollup tests passed; the complete official inputs were actually used
for all three reports, all output totals reconcile, and deliberately using
the Jan 1 map with the stable inventory was rejected. No runtime or runner
code was changed in this increment. Full feature execution, label gaps,
reference assertion alignment by feature, unsupported capabilities, and
release-level verification remain open.
