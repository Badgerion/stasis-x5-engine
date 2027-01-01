# Stasis upstream ECMAScript conformance milestone

This is a finite, reproducible **Test262 subset**, not a full Test262 result
or proof of browser compatibility. The official suite is [TC39 Test262](https://github.com/tc39/test262),
pinned at [3bdf15a6e251c469fea90cc613486b84272785a7](https://github.com/tc39/test262/tree/3bdf15a6e251c469fea90cc613486b84272785a7)
and distributed under [the upstream license](https://github.com/tc39/test262/blob/3bdf15a6e251c469fea90cc613486b84272785a7/LICENSE)
(BSD-3-Clause license text and contributors' copyright notices). No third-party
test or harness code is redistributed in Stasis.

## Acquire and execute

Run in the Stasis checkout, using Node >=18 and a local pristine Test262
checkout. The capture may be sparse; the selected directories contain the
whole fixture graph used by this subset.

```sh
git clone --filter=blob:none --sparse https://github.com/tc39/test262.git ../test262
git -C ../test262 checkout 3bdf15a6e251c469fea90cc613486b84272785a7
git -C ../test262 sparse-checkout set harness \
  test/built-ins/ArrayBuffer test/built-ins/Set test/built-ins/TypedArray \
  test/built-ins/Promise/withResolvers test/built-ins/RegExp/prototype \
  test/language/module-code
node bench/test262/run.mjs ../test262 --jobs 3
```

The default exit status is nonzero for any failed, unresolved, crashed or
harness-error variant. `--report-only` deliberately relaxes **exit status only**
for diagnosing the baseline, not classification. `--out path` writes the full
JSON observations (default `realworld-results/test262-milestone.json`).
`--engine-root /path/to/candidate-checkout` points the same runner to another
candidate's actual packaged `src/index.js`/guest artifacts without copying
runtime files. `--group 'RAB'`, `--group 'Set methods'`, etc. focus reruns.
`--jobs 1..6` and `--timeout 1000..30000` set explicit bounds; no unlimited
workers or timeouts.

The committed manifest has an explicit metadata/source-hash row per selected
file. Reproduce the selection with the optional
`python3 bench/test262/generate-manifest.py ../test262` (Python 3 + PyYAML).
Do not select/prune tests after seeing outcomes. The pinned revision, clean
source tree and individual selected source hashes are checked.

## Scope and accounting

* All tests in ArrayBuffer resize/resizable/maxByteLength, transfer and
  transferToFixedLength directories; targeted resizable typed-array length,
  byteLength and byteOffset tests; all Set.union tests and selected related
  Set method behavioral tests; Promise.withResolvers, Unicode Sets regexp,
  static/cyclic modules, parse/resolution/runtime negatives, TLA, dynamic
  import and import-attribute grammar. These are 215 unchanged official
  files, 408 strict/sloppy/module variants before static skips.
* Standard Test262 `sta.js`, `assert.js`, declared includes and async
  `doneprintHandle.js` are loaded into the actual guest. Every script is
  global code via the guest's native classic-script hook; strict variants
  receive the usual `"use strict";` prefix. Modules use native import, exact
  pinned local fixtures and no external network. No browser-side mocks or
  Node execution of the test body.
* One new process/guest per variant (128 MiB guest memory limit, bounded
  output/fixture data), so a test cannot contaminate another. A hard
  process deadline terminates a stalled guest; async progression has a
  bounded number of engine checkpoints. Positive tests require normal
  completion, async tests require exactly one success marker and no
  unhandled promise rejection. Negative tests compare the **actual guest
  constructor identity** with the expected constructor, not host strings.
  Module parse/resolution vs runtime staging is distinguished by the
  original Test262 `$DONOTEVALUATE` sentinel and exact fixture loading, not
  independent instrumented parser-stage proof.
* Required target-feature probes prevent a missing built-in from giving a
  false pass to a descriptor/negative test. A missing required target
  feature is **failure**, never an automatic skip. The result also exposes
  the test-body outcome separately from the conservative Stasis milestone
  gate (including feature probes, rejection tracker and fixture checks).
  The probe does not prove every semantic aspect of a feature; the
  official assertions remain the test.
* The only implemented host hook beyond async print is Test262
  `$262.detachArrayBuffer`, via Stasis's genuine structuredClone transfer
  with an additional verified detach check. Unsupported host API
  `$262.createRealm` is explicitly excluded. Newer immutable ArrayBuffers
  are outside the ES2024 milestone and explicitly excluded (8 skipped
  variants in all). Host-dependent tests requiring agents/realm/GC,
  arbitrary evalScript, nondeterministic flags, all unrelated directories,
  stress limits, and full ECMAScript Test262 conformance are not claimed.
* The report distinguishes `pass`, `fail`, `skip`, `harness-error`,
  `pending-timeout` and `process-timeout`. A missing fixture cannot pass a
  negative test merely by causing an error of the expected type.
* The current harness drives the packaged Node host and guest artifact;
  it is separate from Rust-host integration/cold-resumption and WPT
  verification. Snapshot correctness remains an independent release gate.

The report's guest WASM SHA256, bootstrap SHA256, suite commit and path-level
results identify exactly what was executed. The baseline is expected to fail
for unsupported features. No claim of upgraded compatibility is valid until
the same selection is rerun on the actual candidate.

## Separate Figma class-field grammar addendum

The original 408-variant milestone manifest remains untouched. A second
versioned selection `class-fields-v1` covers 24 official Test262 sources
(48 strict/sloppy variants) around named public/static fields and
private-name restrictions. It includes early SyntaxErrors for literal or
quoted static prototype and constructor fields, runtime errors for
computed static prototype, computed constructor controls, private
constructor early errors, and valid static private prototype methods.

```sh
git -C ../test262 sparse-checkout add test/language/statements/class test/language/expressions/class
STASIS_TEST262_SELECTION=class-fields-v1 node bench/test262/run.mjs ../test262 \
  --out realworld-results/test262-class-fields.json
# Rebuild/audit the addendum's selection:
python3 bench/test262/generate-class-fields-manifest.py ../test262
```

The upstream class directories inspected did not contain an exact
positive literal public instance field named `prototype`; Stasis's owned
regression for that syntax and subsequent heap resumption is separate
from the official Test262 counts. The addendum checks the related
standard boundaries and does not substitute an authored fixture for an
official test.

## Stasis-owned host import attribute policy

```sh
node bench/test262/host-import-attribute-policy.mjs
node bench/test262/host-import-attribute-policy.mjs /path/to/candidate
```

This is an independent product policy assertion, **not** a Test262 result.
The official Test262 import-attribute-value-string-double case assumes its
host will accept an arbitrary `test262` attribute and reach a deliberately
invalid imported fixture. Stasis's real embedder rejects unknown attributes
and only accepts no attribute or exactly `type:'json'`. The regression test
checks allowed JS/JSON module behavior and denies arbitrary static and
dynamic attributes before fetching/evaluating unauthorized resources,
including cached valid modules; it requires no unhandled rejection.
The original official failure remains reported separately as a
host-prerequisite incompatibility; no false Test262 pass.

## Separate compiler binding-index addendum

```sh
git -C ../test262 sparse-checkout add test/language/eval-code/direct test/language/global-code
STASIS_TEST262_SELECTION=lexical-v1 node bench/test262/run.mjs ../test262 \
  --engine-root /path/to/candidate --out realworld-results/test262-lexical.json
# Optional regeneration:
python3 bench/test262/generate-lexical-manifest.py ../test262
```

This fixed, separate selection guards the large-module compiler's
global declaration/module closure name-index optimization: official
global lexical and var/function declarations, collisions and redeclarations
across separate scripts, direct eval local/global scoping and strictness,
module binding aliases, indirect live updates, and re-export cycles and
negative resolution. For this addendum only, Test262's host
`$262.evalScript(source)` is implemented via Stasis's existing **native
global classic-script evaluator**, so each cross-script declaration uses
real global declaration instantiation and guest errors; it is not a
local direct-eval substitute. Other unsupported host APIs remain skipped
before execution. The original 408-case and class-field selections
are unchanged.

The lexical addendum's exact circular re-export graph includes one
upstream named sibling test (not a `_FIXTURE` file), imported by its actual
upstream fixture. Only that dependency is separately authorized by path
and SHA256 in the manifest. General named-test resolution remains denied.
An initial pre-optimizer diagnostic correctly exposed the missing
harness authority as a harness error, not a JS engine failure; the
explicit fixture correction does not alter any official test body.
