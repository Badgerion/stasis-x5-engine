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

## First upstream candidate (before the class-field and consumed-rejection fixes)

Guest Wasm:
`62566c50a2845bd99f7a8c86e7110541706b10b2171ab0d8da35b64ff0424d0a`.
Main guest bootstrap:
`039380c12853616e10ab113c1eaa004bc82d8fbc1c6e21e299742e78b4ebd05a`.
Legacy RegExp bootstrap adaptation:
`8578024d9581330c4da9dbf15eb794b950d4dd852af53fd5da32e8e83fffe7ca`.
The candidate checkout was frozen before execution. Exact pinned original
manifest, actual packaged guest, 3 workers, 352.678s. Full local report
SHA256 `de85fe155a1f9db4ed9fa0ff3e5f26679a69b5bcd6467a828c2babab38b51fbf`.

| Selected group | Pass | Fail | Skip |
|---|---:|---:|---:|
| Resizable ArrayBuffer | 84 | 0 | 2 |
| ArrayBuffer transfer / transferToFixedLength | 92 | 0 | 4 |
| Resizable TypedArray lengths and offsets | 38 | 0 | 0 |
| Set algebra methods | 142 | 0 | 0 |
| Promise.withResolvers | 12 | 0 | 0 |
| RegExp Unicode sets | 10 | 0 | 2 |
| Modules | 8 | 2 | 0 |
| Import attributes | 3 | 1 | 0 |
| Top-level await / async module | 8 | 0 | 0 |
| **Total** | **397** | **3** | **8** |

All **356** runnable variants previously failing the required feature probes
now pass. All old green variants remain green. No pending, process or
harness timeout/error. The identical three previous non-feature module
failures remain; no selected test has been silently reclassified or
removed. This is an intermediate candidate, not an exact final main
verification.

## Separate class field grammar boundary addendum

The actual Figma entrypoint exposed a distinct parser bug in a public
instance field named `prototype`. The pinned official Test262 class
directories do not contain an exact positive literal instance-field case
with that name. A separate, versioned `class-fields-v1` manifest adds 24
official files (48 strict/sloppy variants) as related grammar guards for
forbidden static prototype/constructor and private constructor names,
runtime computed-name behavior, and valid static private prototype
methods. The original 408-case selection remains unchanged.

Manifest SHA256:
`a948b6d4984fe733768683b98845ae1d7905c1c9912d0a14adf219e13408b95f`.
The complete original released guest baseline passed **48/48**, 68.699s;
local report SHA256
`9c6b6610bc594a84c60e80142255295b430841ede4e948b082465897110bcec2`.
This guards against weakening correctly rejected syntax while fixing the
newly exposed accepted syntax.

An independent **Stasis-authored, not official Test262** probe confirmed
both the old guest and first upgraded guest reject literal and quoted
instance prototype fields with `SyntaxError: invalid field name`; computed
instance field `["prototype"]` already correctly produced own property,
value, and unchanged real prototype. Both guests reject literal static
prototype, public constructor field and private `#constructor`; a static
private `#prototype` field with a reader succeeds. The actual instance
field regression must pass on the corrected guest separately from the 48
official guard variants.

## Explicit host import-attribution policy gate (non-Test262)

The actual Stasis embedder only accepts no import attributes or the JSON
type. [A separate Stasis-owned probe](../bench/test262/host-import-attribute-policy.mjs)
passed on both the original release and the final standalone upstream
candidate `fcf230cb32a63ddb9311c51fb7af030e7f062678f747610ceb1b33afc12609a3`:

- no-attribute genuine JS imported and evaluated once;
- `type:'json'` genuine JSON default export decoded to `{value:42}`;
- arbitrary static `test262` attribute denied before the dependent
  module resolver was called;
- arbitrary dynamic attributes, unsupported type and mixing JSON type
  with extra arbitrary keys denied even on cached previously valid modules;
- no unauthorized module code executed, no unhandled rejection.

The original official Test262 test assumes the test host authorizes its
arbitrary attribute. That prerequisite differs from the deliberately
restricted production host; its expected fixture SyntaxError cannot be
claimed as a pass. The strict runner continues to report it as a failure
with the observed TypeError. This separate Stasis assertion validates
the intended policy, not an ECMAScript-conformance substitution.

## Corrected standalone candidate: class-field and module regression gates

The corrected standalone guest Wasm
`fcf230cb32a63ddb9311c51fb7af030e7f062678f747610ceb1b33afc12609a3` passed
all **48/48** official `class-fields-v1` variants (no skip/harness error or
timeout, 96.166s). Local report SHA256:
`77c0eabec90e34965d1fdc523f1fb0eb096109321ed8ed2cc6b54392bf79df69`.
The separate actual Stasis-authored instance prototype probe now gives
`[7,true,true,8,true,true]`: the literal and quoted public instance
fields hold their expected value and are own properties, while their
real object prototype remains the corresponding class prototype.

Both previously failing official module runtime cases independently passed
on this exact guest with their expected guest constructors and **zero**
unhandled promise rejections after the maintained QuickJS-ng rejection fix
was backported. These focused results are not a substitute for the complete
standalone/integrated corpus rerun.

## Corrected standalone complete rerun

The exact corrected standalone guest `fcf230cb32a63ddb9311c51fb7af030e7f062678f747610ceb1b33afc12609a3`
ran the unchanged 408-variant selection in 242.499s (4 isolated concurrent
children). Local JSON SHA256:
`2d9b4407a7f2624e67bac7d4a55216d685eab75043a52630a2bf082886d29224`.

| Selected group | Pass | Fail | Skip |
|---|---:|---:|---:|
| Resizable ArrayBuffer | 84 | 0 | 2 |
| ArrayBuffer transfer / transferToFixedLength | 92 | 0 | 4 |
| Resizable TypedArray lengths and offsets | 38 | 0 | 0 |
| Set algebra methods | 142 | 0 | 0 |
| Promise.withResolvers | 12 | 0 | 0 |
| RegExp Unicode sets | 10 | 0 | 2 |
| Modules | 10 | 0 | 0 |
| Import attributes | 3 | 1 | 0 |
| Top-level await / async module | 8 | 0 | 0 |
| **Total** | **399** | **1** | **8** |

The remaining unchanged official failure is the intentional host
prerequisite mismatch described above; the independent product policy
test passes. No harness-error, pending-timeout or process-timeout.
The class-field addendum remains **48/48**. Neither the official remaining
failure nor the eight predefined skips are included in passing counts.

## First integrated candidate: focused gates

The exact frozen integrated Node package had guest
`9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`,
guest JS bootstrap
`06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`,
layout `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`,
and unchanged legacy RegExp bootstrap
`8578024d9581330c4da9dbf15eb794b950d4dd852af53fd5da32e8e83fffe7ca`.
This integrates the raw module loading, WebIDL and upstream JS updates.

Class addendum: **48/48** passed on this exact package, 66.766s, JSON
SHA256 `a35e02a0ecd55ebedd07638ae61a8a87321c94e9cca1935c919df018c28b0859`.
The separately authored host attribute policy probe also passed with the
same three authorized resolver calls and four denied unknown attributes.
Targeted native reruns of both historical module runtime negatives passed
with exact expected constructor identity and zero unhandled rejections.
The arbitrary Test262-host attribute case remained a precise observed
production policy TypeError. Full integrated rerun results follow.

## First integrated candidate: complete milestone rerun

Exact integrated guest `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`
ran the original unchanged 408-variant selection in 342.456 seconds,
four isolated concurrent children. Full local report SHA256
`a1ec1d781f7fc7f5aba9ef553ff73f689b4261ac69cfd349e778791e868d38c1`.
The result exactly matches the corrected standalone totals:
**399 passed, 1 official host-prerequisite incompatibility, 8 static skips**.
All 356 previously missing core feature cases remain green; all 10 module
and 8 top-level-await cases pass. There were zero harness errors or
timeouts. The sole nonpassing official test is unchanged:
`test/language/module-code/import-attributes/import-attribute-value-string-double.js`
expects its Test262-specific host attribute to be accepted; the actual
Stasis host denies it with a TypeError before loading the fixture.
The separate Stasis policy test passed on this exact integrated package,
as did all 48 official class-field guard variants.

This is a scoped actual packaged guest pass of the 399 compatible runnable
variants, not 100% Test262 conformance and not a waiver of the one
incompatible official result.

## Compiler binding-index addendum: pre-optimizer baseline

The original milestone and class addendum remain unchanged. The separately
versioned `lexical-v1` selection (38 official files, 56 variants) targets
the compiler's global/module name-index optimization rather than unrelated
new language features.

The initial exact integrated baseline ran 55 passes and one **harness-error**:
`instn-iee-err-circular-as.js`'s actual upstream fixture reexports from
the named sibling `instn-iee-err-circular.js`, rather than a file with the
usual `_FIXTURE` suffix. The strict local resolver had denied that path.
A harness-only correction pins the single named sibling by path and
SHA256 in that manifest row. The rerun then reached native circular
resolution and threw the exact expected guest SyntaxError, with no
refused fixture or rejection. The original upstream test bodies and
selection were not changed. No arbitrary named test/module authority
was added.

Corrected lexical manifest SHA256
`3e7f4179cf67435f45729843c47151bf37b4947e9e385b1639e79e3af9029a9e`.
On the exact integrated pre-optimizer guest
`9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`,
the complete corrected baseline passed **56/56** in 41.149s
(three bounded isolated concurrent children):

| Compiler guard group | Pass |
|---|---:|
| Direct eval bindings and strictness | 22/22 |
| Global declarations and cross-script redeclarations | 24/24 |
| Module binding aliases, live imports and cyclic re-exports | 10/10 |

Zero failures, skips, harness errors, pending or process timeouts.
Full local JSON report SHA256
`9598faa5b563bd34b4445fad08d2b0740c8fdbab861d11e00999aefae4c64eca`.
The exact optimized guest must preserve these outcomes.

## Exact stage1-rebased compiler optimization candidate

The large-module compiler name-index optimization was rebuilt on exact
stage1 main `26ab01f2472366d75923959f5dc7f36139c32628` (optimizer source
HEAD `abd060b06cb18aa1ba1404ac6302576382b3b398`). The actual frozen
packaged candidate guest SHA256:
`ed43358e5f7f1ee56f5eda45f9ea86c7ad46013614b3aa11f98670b99a1d05e9`.
Guest JS bootstrap and layout hashes equal the earlier exact stage1:
`06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`
and `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.

The corrected lexical-v1 manifest was run unchanged:

| Compiler guard group | Pass |
|---|---:|
| Direct eval bindings and strictness | 22/22 |
| Global declarations and cross-script redeclarations | 24/24 |
| Module binding aliases, live imports and cyclic re-exports | 10/10 |
| **Total** | **56/56** |

No failures, skips, harness errors or timeouts (46.301s). Local JSON
report SHA256 `f7915868dae3b3be897799b183d7d2bb70786384064a4793a11c3223a091c4fd`.
The candidate preserved every exact pre-optimizer outcome.

The earlier milestone's focused native module and asynchronous groups also
ran on the same candidate, with these outcomes:

| Group | Pass | Other | JSON report SHA256 |
|---|---:|---:|---|
| Modules (positive/negative) | 10/10 | 0 | `30a77baf18d585c1c3c6005160a73f5be767b30dcf15a2fc3e2d739060e96d2b` |
| Top-level await | 8/8 | 0 | `9040379320c04f45e05ded3cb992aa714d23ee06f1a5cc88a49b6353ba3e1f5a` |
| Import attributes | 3/4 | 1 known host-prerequisite mismatch | `cd4feec886c8d99a67e33f1aff10f75d81cad4edc24d67ca320c4b823b9aee9c` |

The sole official import-attribute nonpass again observed the intentionally
unsupported arbitrary Test262-host attribute as TypeError. The separate
Stasis-owned host policy test passed with unauthorized code not evaluated,
four unknown attributes denied, and zero unhandled rejections. This is
focused independent compiler regression evidence, not a rerun of all 408
milestone variants on the new optimized artifact.

## Separate sparse source-position candidate

The compiler's subsequent sparse source-position representation was
tested on a frozen actual packaged candidate independent of the earlier
name-index tests. Exact guest SHA256
`17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061`;
guest JS `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`,
layout `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.
The same corrected lexical-v1 selection and earlier module/async groups
ran on that exact independently frozen artifact, with no new failures:

| Guard group | Pass | Other | Local JSON SHA256 |
|---|---:|---:|---|
| Lexical/direct eval/global/module binding optimization (lexical-v1) | 56/56 | 0 | `4085b666d50ab8881ff2d7d9bd3c613b507f5c875ae57e503f60f0d148fcf530` |
| Native modules | 10/10 | 0 | `a582d5045e29d91f56b08ef7ff6ea2f9b6b98169d7f31db3d273ea8dbd9d2c71` |
| Top-level await | 8/8 | 0 | `044aca836d502a7a9afc4375b940e8284c9eb3d6effcc115b71b10aa09a33cc0` |
| Import attributes | 3/4 | 1 known host-prerequisite mismatch | `037b7fc788b1cf1f40c2a616a975e0df2bfceca2b1ff21336ca468f3a7cb4e5e` |

The 56 lexical passes break down into 22 direct-eval, 24 global declaration
and 10 module binding alias cases (54.581s). No harness, pending or process
timeout, or extra official test failure. The one unchanged official
arbitrary Test262-host capability prerequisite still reports failure with
the intentional TypeError; the independent Stasis host policy gate passed
with four denied unknown attributes, no unauthorized evaluation, and no
unhandled rejection. This is focused compiler evidence for this specific
sparse source-position artifact; the 408-case milestone full-run counts
above refer only to the precise stage1 artifact and standalone upstream
candidate, not this newer optimization.
