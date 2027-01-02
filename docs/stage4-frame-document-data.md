# Separate ordinary frame capture from trusted bootstrap source

On the stage-four composite `7824463`, the unchanged prior five compiler
gates had **two complete passes** (Vue and deployed Svelte), and three
failures (standalone Sandpack, original React gallery in Sandpack, and
original Next-parent-driven Sandpack). The Sandpack compiler did not
initialize at all. A read-only observation of the original frame creation
and message state showed zero frames and no messages, even after 70
cooperative ticks:
`iframe bootstrap failed: RangeError: frame bootstrap exceeds capacity`.
This is not a failure of the provider compiler or an insufficient wait.

The source combines trusted DOM and frame-enrollment implementation,
serialized captured HTML and captured static resources in the native
aggregate trusted-source admission (1 MiB). Stage-four code growth
exposed the earlier conflation. The existing approval gate for ordinary
external frame capture remains 512 KiB and the existing captured worker
resources have an independently bounded native JSON data table.

Source commit `ecd6c53` uses that existing **data-only** table for ordinary
captured HTML/resource data as well. The existing native 16 MiB per-frame
and 32 MiB aggregate capture ceilings count these data bytes; no native
trusted code capacity or worker/source/host authorization limit is
increased. Existing host scope, exact URL, MIME, embedding, ordinary
capture bounds and worker source admission remain; native parses data as
JSON, the frame consumes and deletes the enrollment global before any
application script executes. No application source, compiler, original
input, or effects are spoofed.

Candidate SHA-256:
- guest.wasm `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25` (unchanged).
- guest.js `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a` (unchanged).
- layout.wasm `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`.
- workers.js `afefe5bc4c5b50789d48fc1f8212152b02fa012dfad87770d5b2fcacd6223afb`.

Fresh exact unchanged original compiler gate harnesses used only prior
hash-keyed local immutable source captures, copied without snapshots,
with hard curl refusal. Restore processes are distinct and consume only
newly frozen snapshots. There were **zero curl invocations** across
all three corrected original compiler gates below.

| Genuine prior gate | Fresh snapshot bytes | Cold restore | Result |
|---|---:|---:|---|
| Standalone upstream Sandpack/Babel | 19,861,806 | 2,257 ms | SANDPACK_FULL_COMPILE_COLD_PASS |
| Original React.dev gallery source in Sandpack | 21,137,260 | 2,442 ms | ORIGINAL_GALLERY_COLD_PASS |
| Original Next parent-driven actual gallery | 49,841,582 | 5,647 ms | REACT_DOCS_REAL_GALLERY_COLD_PASS |

The standalone upstream compiler produced initial output at turn40,
preserved actual prior click plus pending queued evaluation and proxy
identity, then cold delivered pending/new clicks to 3 and actual HMR
produced a different heading at turn20, with a fresh real click to 1.
No cold checkpoint errors or additional resolvers. The original React
source compiler executed the unchanged original gallery application
with actual package responses, then cold PID47→63 retained count2 and
actual Next changed the original gallery to count3. The Next parent
autonomously started its own compilation, then original Next controls
advanced 1→2; fresh PID79→94 retained the same actual frame proxy/button
and model/paint, then original Next advanced to 3. Zero cold resolver,
logs, rejection or checkpoint errors. The earlier known recovered
bounded startup microtask errors remain visible (16, 16, 32).

Snapshot SHA-256 values (not redistributed):
- Sandpack `57933dbf085efbfa20b855a7e618e15c2ba4edaa15108906be3859b320a54416`.
- Original React `b1b98820a606b3442bae450e7b1e2bc3dd4399b4c0f1d49c1ca36f77efa96ab5`.
- Next parent `5d20ae3f55fc59b9a974e81cee2eb63a4722eef7452d4435be746c44fa0840f2`.

The other two original compiler gates are being repeated on this exact
source; root coordinates integrated native/full regression and pool
verification. No Hollow changes.

## Remaining two compiler gate repeats (exact same final candidate)

Vue and Svelte were repeated with previous snapshots moved out of their
input directories before the fresh freeze. All stages exited zero.

| Original gate | Fresh checkpoint bytes | Cold restore | Actual continued action |
|---|---:|---:|---|
| Vue examples Counter REPL | 10,311,532 | 4,689 ms | 1→2 via original Count button |
| Deployed Svelte Playground compiler/editor | 24,722,193 | 5,526 ms | 1→2; source edit recompiled; real click 0→1 |

Vue PID24→39 kept editor/frame/message proxy and original button identity;
no cold module/network calls or rejection. Actual original Vue runtime
capture remained pinned. Full SHA-256
`82078819e5dc6b0feabb8d64fd5ea042d140ddbb2ad6acc8f261c10ad7d47321`.
The two known optional es-module-shims capture denials remain.

Svelte fresh original bootstrap executed seven scripts with no step
errors; fresh boot 9,691,689 bytes. The original Svelte 5.64 compiler
and original Wasm parser compiled Hello world at turn44; real click
0→1. Fresh PID69→84 preserved original result/button identity,
count1 and real click→2. Actual CodeMirror source edit changed
world→restored; deployed compiler rendered Hello restored at turn43,
then real new button increment 0→1. One recovered bounded microtask
error each at initial compilation and recompile. All response data
was exact hash-keyed local captures; the one version query during
recompile used its recorded 307-byte immutable response. Full SHA-256
`a6cccc6dbe8d493ed49eed0da8ddae6b8c04d7bf54844025f732c3deeb830997`.

**Five of five actual compiler/source regression gates passed on the
same exact frame-data-enrollment candidate, all with fresh checkpoints
and independent OS restores.** No curl attempts on either final replay
batch. No previous checkpoints reused, no native helper or application
source substitution, no actual provider traffic, no Hollow changes.

## Affected Node suite

Exact candidate rerun: 31/31 passed, zero failures/skips, from
`external-iframe-resume.test.mjs`, `frame-data-resume.test.mjs`,
`frame-workers-resume.test.mjs`, `iframe-resume.test.mjs`, and
`base.test.mjs` in one invocation. Includes the newly added 430 KiB
captured-document test with hidden temporary enrollment, cold proxy
identity and continued real message plus oversize host rejection; original
native aggregate UTF-8 source limit, 16 MiB bootstrap and three-tenant
retained-pool integrity all passed. Integrated native cross-host suite
is separately verified by root.
