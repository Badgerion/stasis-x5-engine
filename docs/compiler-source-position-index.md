# Bounded sparse compiler source-position checkpoints

## Provenance and scope

The exact post-upstream JavaScript engine baseline is stage1
`26ab01f2472366d75923959f5dc7f36139c32628` plus the scoped global declaration
and module closure hash indices (source commits `352029e`, `abd060b`). The
corresponding guest SHA-256 is
`ed43358e5f7f1ee56f5eda45f9ea86c7ad46013614b3aa11f98670b99a1d05e9`.

In Bellard QuickJS's original `compute_pc2line_info`, the comment explicitly
suggests recording line/column every N bytes to avoid repeated expensive
`get_line_col_cached` calls. This patch implements that suggestion using the
engine's own line/column scanner and preserves its behavior, including LF-based
debug lines and UTF-8 codepoint columns. It does not remove debug information,
change JS grammar or source admission, shorten source text, or modify bytecode
format. No new upstream code is imported by this patch.

The temporary checkpoints index is constructed only after successful parsing,
for sources ≥64 KiB with a table ≤1 MiB, using a 512-byte stride. Allocation
failure preserves the original cursor algorithm. The table is freed after
function object creation, success or failure; nothing persists into a snapshot.

Source commit `ff9d8ac8b34aa49f4c65e3023e8cc5b49352382e`. Candidate guest
SHA-256 `17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061`,
built using the pinned WASI SDK 35 release compiler and repository build flags.

## Reproducible tests

`node --test test/source-position-resume.test.mjs test/compiler-global-index.test.mjs test/large-module-resume.test.mjs test/wasm-package.test.mjs test/webidl-reflection.test.mjs`

25/25 targeted Node tests passed on the candidate. The new two position tests
also pass on the unoptimized exact baseline guest, making its recorded golden
stack an independent prepatch oracle. They cover long and multiline source,
astral/multibyte UTF-8, CRLF/lone CR/LS/PS grammar, nested source-position jumps,
exact filename/line/column + non-ASCII function source strings, syntax error and
subsequent recovery, and cold restore. Native Node's VM independently checks
behavior for the standardized CRLF subset; its UTF-16 columns and additional
newline separators are not treated as Bellard debug-coordinate parity.

Run `node bench/realworld/source-position-profile.mjs long 16 96` and
`node bench/realworld/source-position-profile.mjs multi 16 96` (depth 96,
16 MiB; see script arguments). Three runs on each exact artifact, same local
environment under concurrent test activity, returned the actual nested
function's result (42):

| Shape | UTF-8 bytes | Baseline ms (three runs) | Candidate ms (three runs) | Median speedup |
| --- | ---: | --- | --- | ---: |
| Long line | 16,781,494 | 5962, 4126, 3392 | 447, 708, 364 | 9.2x |
| Multiline | 16,794,268 | 5933, 6531, 4643 | 228, 145, 558 | 26.0x |

Reported outer guest memory was 29,949,952 bytes on every run. These are
compile-and-evaluate timing samples, not universal speedups or isolated
production capacity claims.

## Actual public VS Code web workbench

The anonymous captured deployed workbench source is exactly 26,828,547 bytes,
SHA-256 `397bb01437179c43f3bf930eb158c07cb38877afe9a42014a0a0ecccd19a0d4d`,
from the original versioned public CDN. No source transformation, bundled
substitute, or application patch was used. The explicit allowlisted raw source
resolver and 512 MiB diagnostic guest cap are unchanged.

On exact baseline, raw UTF-8 admission succeeded but 180-second diagnostic
ended during compilation. CPU sample buckets at 60–90, 90–120, 120–150,
150+ seconds were 89.8%, 92.3%, 92.9%, 96.1% in
`get_line_col_cached` respectively. A separate 300-second retry measured
239.053s from start of original scripts to compiler return, then 240.129s to
script completion; six original executable entries succeeded. Guest high-water
at compiler return: 268,042,240 bytes. The old startup diagnostic stopped after
one tick, no workbench or editor.

On the exact sparse candidate, raw admission occurred in 730ms, compilation
returned at 37.831s (6.3x shorter observed time), and original scripts completed
in 39.520s; all six executed successfully. Guest high-water at compiler return:
268,435,456 bytes. This is actual native compilation, not a constructed AST
or a stub module.

An extended diagnostic cooperatively advances original browser lifecycle and
timers and provides the captured original CSS, while recording every denied
network/module request. It observes actual `.monaco-workbench` mounted with
476 DOM nodes and real performance bootstrap marks; no `.monaco-editor` yet.
Unmodified workbench hit the following genuine blockers:

* `TypeError: not a function` at original source line 575 column 72196,
  precisely `this.viewContainer.children.item(i)`; guest
  `Element.children` currently returns a filtered plain array.
* Extension host startup rejects because `crypto.subtle` is unavailable.
* Two observed exact public CDN modules were not captured/authorized by this
  diagnostic: `keyboardLayouts/layout.contribution.linux.js` and
  `node_modules/tas-client/dist/tas-client.min.js`.

The original workbench compiler gate is now demonstrated, and a genuine
partial workbench mount is observed, **not** an editor interaction/resumption
pass. Network was denied rather than fabricated. Additional app-runtime
compatibility and separately authorized reproducible captures are required.

The 180-second startup diagnostic did not return a final report: it completed
tick 28 (including the 476-node workbench observation) but was still in tick 29
at cutoff. The earlier observations and compiler timings are preserved; no
successful startup/interaction/cold-resume claim is implied by the partial log.

The exact two observed CDN module responses were later captured anonymously
with bounded HTTPS (no redirects or credentials), HTTP 200, gzip. Original
wire and decoded sizes and decoded SHA-256:

| File | Wire bytes | Decoded bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Linux keyboard layout | 3185 | 18875 | `804fd42682ce91291869c9f99f1ced9a503ecc7dae6b507f898d2bad31e56f8f` |
| tas-client static script | 3700 | 12964 | `ac0d34976a8a94bc86cb8c082e881eb587e5396b705e3e53fd462fa9cd99ca63` |

Capture/replay source commit `8b87372eb04b56579e3a3bef9fa8df3743978f5b`.
The new explicit `raw-startup-static` mode resolves only these pinned static
module URLs plus the pinned CSS; app network requests remain denied. It has
not yet been run against a candidate containing the live collection and secure
context crypto fixes. The static captures are ignored by git and reproducible
using `bench/realworld/vscode-capture.py`; no third-party content is
redistributed in the repository.

## Combined stage2 actual original workbench, including WebSocket

Runtime frozen at stage2 `6718eed` (merging stage1 evidence with compiler
optimizations and WebSocket) before replay-only changes. Runtime artifacts:

- guest.wasm: `17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061`
- guest.js: `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`
- layout.wasm: `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`

The exact original capture hashes above remain unchanged. The derived
six-executable-entry JSON file SHA-256 is
`c9ccb02f309197b565fdbe6537b79a5e0afe80deecfcc4aaf1e76f709c2cc3cf`
(including the original NLS file SHA-256
`7f11f9d63106a887b17f6b7d6022bf54bde9029a52d88d516b459569388da3b3`).
Manifest verification was made explicit in the replay harness after this run.

Reproduce with `timeout --kill-after=5s 180s node --max-old-space-size=768
bench/realworld/vscode-heavy.mjs raw-startup-static` using the exact captures.
Observed:

- Original 26,828,547-byte immutable source admitted through native UTF-8 at
  1284ms, outer guest memory 47,972,352 bytes.
- Native compiler returned at 40.251s, guest memory 268,500,992 bytes. Original
  scripts completed at 42.140s and all six executable entries succeeded.
- Original bootstrap object and all three performance marks observed. At
  tick 28, both pinned original static modules resolved with their exact
  decoded source bytes, and the actual workbench mounted: 478 DOM nodes,
  zero `.monaco-editor` nodes. Earlier two missing-module rejections absent.
- Only remaining observed unhandled rejection at tick 28:
  crypto.subtle missing. Original line 30 column 28478 checks secure-context
  availability and awaits `digest("sha-256", TextEncoder().encode(JSON...))`
  for the extension-host iframe's stable origin.
- Original `children.item(i)` TypeError remains. Tick 29 requested a
  telemetry SDK static module which was not captured or permitted; all
  application network continued to be denied. Process hit outer timeout
  (exit 124) during tick 29, no final report or editor interaction.

Separately `node bench/realworld/vscode-static-module-probe.mjs` on same exact
runtime proved both unmodified captured source modules evaluate and fulfill
native dynamic imports: real keyboard class registered **five** layouts,
including US, and tas-client exported an ExperimentationService function.
No service instance, telemetry/auth calls, or network request was made.
Resolver invoked only the two explicit pinned URLs. This independent module
smoke is not a full-app startup or extension-host pass.

This is direct evidence of native original workbench execution and partial
startup, not yet a functional editor or cold-resume application gate.
