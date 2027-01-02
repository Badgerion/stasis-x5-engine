# Final exact stage-four Test262 regression gate

Frozen candidate `7824463`, guest Wasm SHA256
`2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`,
main bootstrap SHA256
`c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`.
The original clean local Test262 revision was
`3bdf15a6e251c469fea90cc613486b84272785a7`; the committed manifest and runner
were unchanged, one fresh process/guest per variant, three overlapping
children, 15-second per-child deadline and the existing 128 MiB guest cap.
No external network/fixture capture (`GIT_NO_LAZY_FETCH=1`, curl refusal
wrapper recorded zero attempts). No upstream test content redistributed.

## Full 408-variant milestone selection

| Group | Pass | Fail | Predetermined skip |
|---|---:|---:|---:|
| Resizable ArrayBuffer | 84 | 0 | 2 |
| ArrayBuffer transfer / transferToFixedLength | 92 | 0 | 4 |
| Resizable TypedArray lengths and offsets | 38 | 0 | 0 |
| Set methods | 142 | 0 | 0 |
| Promise.withResolvers | 12 | 0 | 0 |
| RegExp Unicode sets | 10 | 0 | 2 |
| Native modules | 10 | 0 | 0 |
| Import attributes | 3 | 1 | 0 |
| Top-level await | 8 | 0 | 0 |
| **Total** | **399** | **1** | **8** |

All outcomes match the previously documented baseline on the corrected
upgraded engine. No new failure, pending test, harness error or deadline.
The six immutable ArrayBuffer variants and two host createRealm RegExp
variants remain explicitly predetermined skips, unchanged. The sole official
nonpass is `test/language/module-code/import-attributes/import-attribute-value-string-double.js`:
expected resolution SyntaxError vs observed TypeError `unsupported module
import attributes` under the deliberate production embedder policy. No
fixture was resolved/executed and there were zero rejections. We retain the
observed failure and do not conflate the host-specific prerequisite with
an ECMAScript semantics pass. Report-only exit status did not alter counts.

Manifest SHA256 `e4f1a4cd65ebe625f7a304afcadee2dc771343771d6c412f1055ac68903a620f`;
full local JSON SHA256 `f6f65648de020b47e25f52154372afe88851af5856d60ead9fdb8ecab8ce8489`;
304.445s.

## Class-field and compiler guards

| Selection | Result | Elapsed | Local report SHA256 |
|---|---|---:|---|
| `class-fields-v1` | 48/48 | 27.204s | `81712d0bc2ea6d35bfaeafee4ccc92d32c30018a2078509ec3f09db9b8949be3` |
| `lexical-v1` | 56/56 | 30.195s | `aa09677c95be52dafc0d09b7f982491d09f11eeed75f17ffd00b61ad2ed14ab6` |

Class manifest SHA256 `a948b6d4984fe733768683b98845ae1d7905c1c9912d0a14adf219e13408b95f`;
lexical manifest SHA256 `3e7f4179cf67435f45729843c47151bf37b4947e9e385b1639e79e3af9029a9e`.
Lexical split: direct eval 22/22, global declarations 24/24, module binding
aliases 10/10. Both selections zero fail, skip, harness error or timeout.
The original milestone independently covers native modules 10/10, TLA 8/8,
import attributes 3/4. No duplicate tests inflated counts.

Independent Stasis-authored real embedder import policy test
`PASS_REAL_HOST_IMPORT_ATTRIBUTE_POLICY`: valid JavaScript/JSON resolution,
four unknown attribute cases denied, unauthorized evaluation false, zero
unhandled rejections. This separately proves the actual host policy, not a
replacement for the one official test result. This is a finite pinned
subset and not complete ECMAScript or Chromium/browser parity.
