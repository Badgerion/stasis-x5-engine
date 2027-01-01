# Upstream ECMAScript compatibility: Test262 milestone baseline

This report uses the actual Stasis packaged Node/Wasm host and official pinned
[Test262](https://github.com/tc39/test262/tree/3bdf15a6e251c469fea90cc613486b84272785a7)
sources. It does not represent the whole Test262 suite, the browser APIs,
the Rust host or fresh-process snapshot restoration. The complete finite
manifest and bounded runner are under [bench/test262](../bench/test262/README.md).
Only the selection metadata and harness written for Stasis are included;
original third-party test code is not redistributed.

## Baseline, released main

- Stasis main: `8b76b7d4967c819c4b7b014d73d0078f7b28bdf7`.
- Test262 revision: `3bdf15a6e251c469fea90cc613486b84272785a7`.
- Guest Wasm: `1843ac9a6db36a7ecc688080448f1bd2697c0c20bdfdc576d626ce40739cff90`.
- Manifest SHA256: `e4f1a4cd65ebe625f7a304afcadee2dc771343771d6c412f1055ac68903a620f`.
- Node v24.24.0, four independent processes, fresh guest per variant, each
  subject to a 15-second child-process deadline and 128 MiB guest memory cap.
- 215 official source files; 408 variants including 8 explicit non-target
  skips. Duration 283.093 seconds. Full local JSON report SHA256:
  `7355d55154e59e443cace6b243f7920c62880b81436f29e75b20688b824ec032`.

| Selected group | Pass | Fail | Skip |
|---|---:|---:|---:|
| Resizable ArrayBuffer | 0 | 84 | 2 |
| ArrayBuffer transfer / transferToFixedLength | 0 | 92 | 4 |
| Resizable TypedArray lengths and offsets | 0 | 38 | 0 |
| Set algebra methods | 0 | 142 | 0 |
| Promise.withResolvers | 12 | 0 | 0 |
| RegExp Unicode sets | 10 | 0 | 2 |
| Modules (positive and negative) | 8 | 2 | 0 |
| Import attributes | 3 | 1 | 0 |
| Top-level await / async module | 8 | 0 | 0 |
| **Total** | **41** | **359** | **8** |

No process/harness errors or timeouts. 400 variants executed, of which 63
test bodies produced their expected outcome. The stricter Stasis gate
withheld 22 of those from the pass count (missing mandatory feature or
unhandled rejection). 356 of the failures were missing required target
feature probes; the 3 others were concrete module/lifecycle issues:

1. `test/language/module-code/eval-export-dflt-expr-err-eval.js` correctly
   rejected the native import with exactly the expected guest
   `Test262Error`, but the module's internal rejected promise also leaked
   into Stasis's unhandled rejection tracker.
2. `test/language/module-code/eval-rqstd-abrupt.js` correctly rejected with
   exactly the expected guest `TypeError` but also produced the internal
   unhandled rejection. Both remain failed in the strict milestone count.
3. `test/language/module-code/import-attributes/import-attribute-value-string-double.js`
   expected a `SyntaxError` from its intentionally invalid fixture,
   but the Stasis host rejected the arbitrary Test262 import-attribute
   key earlier with `TypeError: unsupported module import attributes`.
   This is a host-policy distinction, not a justification for relaxing
   production module admission. The exact outcome is retained as a fail.

Skipped variants rely on immutable ArrayBuffers (newer feature outside this
milestone) or `$262.createRealm` (Test262 host API not supplied). No
selected failure was converted to a skip based on its outcome.

The next acceptance step is running the exact selection on the upgraded,
content-identified guest. No upgrade result is inferred from upstream
release notes alone.
