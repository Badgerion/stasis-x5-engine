# WPT window-launched classic workers

Section 1, runner-only increment. The runtime remains exactly PR #43:
`6bf01ce6d57e5d735e541d35367d902317ef92cc602667ccbd9671439c8a28e5`.
Runner profile `local-wpt-service-v4`, fingerprint
`fb5ef05348230de499b8edbd6f6f05dbccf86e19723f54d9bf16c2458ad1d996`.
Stable WPT revision `378208ebc46feee452369329e2c06599f1d27ac8`.

The upstream generated dedicated-worker wrapper remains strictly checked.
Ordinary WPT window documents can now launch literal classic worker entries
in their original scripts. The adapter prefetches exact same-origin,
policy-free resources from the pinned loopback WPT service, validates the
script dependency graph and registers those bytes before executing the
original parent scripts. A shared dependency is walked for each immutable
worker entry because classic imports resolve against the entry URL, not
the dependency URL. No host execution, no broad resolver, and no external
network or worker-source authority is granted.

The static graph uses the existing lock-pinned Acorn 8.19.2 development
dependency (MIT; run `npm ci` before the service runner). It walks classic
script ASTs rather than matching launch-shaped strings/comments. Literal
entries and imports only, eight entries and 32 distinct captured scripts
per case, plus existing service byte, request, wall time and origin bounds.
Unsupported argument shapes, obvious aliases, computed URLs, module
workers, cross-origin sources, response policy headers and nested worker
graphs are refused. This is a conservative prefetch profile, not a complete
JavaScript dataflow proof or exact browser network scheduling model:
dynamic dispatch, response-dependent script order, arbitrary module graphs
and general worker navigation remain open. The actual host authority
boundary is the closed captured registry and existing origin checks.
The real page harness determines outcomes; the runner does not synthesize
remote assertions. Reports record captured graphs and bounded console
diagnostics, including when a planned worker case times out.

## Objective results

All 14 original cases in `workers/interfaces/DedicatedWorkerGlobalScope/`
can now reach the supported runner (previously 11 unsupported). Results:
**9 pass, 3 fail, 2 timeout**, 27 observed passing and three failing named
subtests. The WPT source and harness were not rewritten.

- Six newly admitted window-driven cases pass, including all 15 named
  structured-clone message subtests, transfer dictionary, null/undefined
  optional argument and empty ports.
- MessageEvent class string is wrong in both parent and worker ("[object
  Object]" rather than "[object MessageEvent]").
- A transfer list containing null does not produce the expected TypeError.
- Genuine ImageData clone tests (direct and nested array) time out; the
  capture succeeded, but these are not passes. Diagnose actual worker
  errors and ImageData clone behavior before implementing a correction.

Same fixed 86-case sample: 14 pass, 18 fail, 2 timeout, 50 unsupported,
2 error, 135,573 unrun. 184 observed passing and 94 failing named subtests.
Exactly one previous unsupported case becomes pass (structured-clone
message, +15 named passing subtests). Shared reference denominator
2,144,324; 179 matched pass, 84 fail, 2 timeout, 1,480 error, 176 unsupported,
2,080,262 aligned unrun and 62,141 unmatched. This remains a diagnostic
lower bound. Do not add the directory results to the fixed sample as
they overlap. No section 1 box newly completed.

The previous real CORS no-preflight and response URL window/worker variants
again pass 15/15 and 4/4 per variant; AbortSignal.any again passes 14/14
in each realm. Presentation sandbox again reaches and fails its actual
assertion (missing PresentationRequest). Controlled worker fixture proves
two live workers in distinct entry directories import a shared script and
then their own relative dependency; dynamic and cross-origin launch refusal
and refusal of policy-bearing source are verified. Controlled opaque and
cross-origin frame fixtures still pass. These controlled fixtures are not
official WPT. Six runner tests, four inventory tests, eight Python
reference/feature tests and all 27 selected WPT regression files (100
named subtests) pass. No runtime files changed, so the prior exact runtime
340 JS / 175 Rust evidence is preserved, not represented as newly rerun.

## Reproduce and inspect

```sh
npm ci
node --test test/wpt-service.test.mjs test/conformance-inventory.test.mjs
node test/wpt-window-worker-fixture.mjs /path/to/stable-wpt
node test/wpt-frame-service-fixture.mjs /path/to/stable-wpt
bench/conformance/wpt-local-service.sh /path/to/stable-wpt \
 --lock=bench/conformance/wpt-reference-stable-lock.json \
 --out=/tmp/stasis-worker-dir.json \
 --prefix=workers/interfaces/DedicatedWorkerGlobalScope/ --limit=30
```

Official raw [directory report](conformance-reference/window-worker-v5-dir.json.gz),
[fixed sample ledger](conformance-reference/window-worker-v5-ledger.json.gz),
[feature rollup](conformance-reference/window-worker-v5-feature-rollup.json.gz)
and [reference comparison](conformance-reference/window-worker-v5-profile.json).
The original raw shard and targeted reports are under
`conformance-reference/window-worker-v5-*.json.gz`.
SHA-256 of uncompressed directory report:
`8d2966ab10bedcc0e89867fa2cf7202f87feaceb2398470c9073bee097efa692`.
Fixed ledger:
`74059c3615747746e6f5e50df8a2c0562d0668c567adbff275c49364b4df3d17`.
Feature rollup:
`f94c96b513fd56f5fe09dbd6c6cd947f593311876985c80886299770a88d4a4e`.
