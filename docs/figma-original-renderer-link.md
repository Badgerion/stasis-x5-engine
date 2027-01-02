# Real original Figma renderer linking, provider boundary

Independent original public prototype replay on stage-four runtime commit
`7264376` (guest.wasm SHA256
`4c1ae1c501b54264e447c6713dcba24e4d956a0ee9fb5d0b9d62b7de597db5d8`).
Earlier exact checkpoint `729e072`, guest
`f5532775b7253172905e523d8d8aba6888bdce7f23f4640277cd17c78682aba5`,
also fulfilled the original compile/instantiate promises. The frozen
original HTML and all original executable code are unchanged. The diagnostic
adds only observation and exact immutable asset replay; no manufactured imports,
fake canvas, example design state, or provider/session traffic.

The actual original preload `WebAssembly.compileStreaming` receives a real
raw Fetch Response for the 30,411,604-byte renderer module
(SHA256 `825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d`).
Its promise **fulfills** with a real Module exposing 2,921 exports.
Original renderer JavaScript then calls `WebAssembly.instantiate` with one
actual import namespace containing 820 entries. That promise **fulfills**
with a real Instance exposing 2,921 exports. These facts are observed through
a transparent proxy returning the original promise, not inferred from the
call or a mocked renderer. The separate opt-in legacy WABT execution and
large raw response policies are required.

In addition to previously captured original dictionary, glue and two
hashed webpack chunks, one actual queryless static module request was
identified and fulfilled: 
`https://static.figma.com/fullscreen/5f1fc19880ac1cdc3828da08f977f93e36abfac8/import/import.shim.js`.
An anonymous exact bounded HTTPS GET (no cookies, auth, redirect) returned
HTTP 200, application/javascript and cache-control max-age=31536000.
Decoded capture 3,983 bytes, SHA256
`e98943125c1c341297ae743bd37374fa3d679294e28774c7bf49119aa00accdd`.
It is admitted under a separate explicit replay flag, with length/digest
validation. Original capture remains ignored/uncommitted.

The final combined run exited 0, all 49 executable scripts succeeded, 468
DOM nodes, readyState complete, no classic/tick errors or unhandled
rejections. All four observed dynamic module requests were served from the
exact allowed immutable captures; no other dynamic script request was made
in this run. The previous query-bearing fallback request was not observed
after the real import shim was available; it was never fetched or rewritten.
Guest allocated 655,425,536 bytes under the explicit 1536 MiB outer cap.
**Zero canvas elements**. This is original renderer linking, not design
rendering, visual interaction or cold-rendered continuation.

Remaining dynamic read/session boundary: the original requests repeatedly
attempted same-origin `/api/files/[redacted]/[redacted]` (GET with
same-origin credential mode), `/api/statsig/bootstrap` with four opaque
query fields, and five socket attempts including actual
`/api/multiplayer/[redacted]` with seven opaque query fields. All such
requests and sockets were refused; no session values, auth headers, query
values or provider data were captured or replayed. A public HTML link does
not establish that a dynamic provider API or session protocol is an
immutable public resource. The next legitimate step is a separately
authorized genuine public/scratch design session, normal scoped
read-only provider access and retained host transport, or a provider
supported public export/fixture. Do not manufacture scene data or treat
the diagnostic bootstrap as a visual pass. Graphics parity for actual
scene shader code remains unverified.

Harness usage from a directory containing the ignored original capture:

```sh
STASIS_ENGINE_ROOT=/path/to/exact/frozen/stasis \
STASIS_FIGMA_WS_DIAGNOSTIC=1 STASIS_FIGMA_TRACE_ACTUAL=1 \
STASIS_FIGMA_DICTIONARY_REPLAY=1 STASIS_FIGMA_GLUE_REPLAY=1 \
STASIS_FIGMA_CHUNKS_REPLAY=1 STASIS_FIGMA_RENDERER_WASM_REPLAY=1 \
STASIS_FIGMA_IMPORT_SHIM_REPLAY=1 STASIS_FIGMA_RENDERER_MAX_MEMORY_MIB=1536 \
node /path/to/diagnostic/bench/realworld/figma-prototype-boot.mjs
```

## Hardened runtime verification

Repeated the same source-only observer and all immutable captures against the
frozen hardened runtime commit
`0e4d6e668636e29328ebd73a8d8713d02fa211c9`,
guest SHA256 `0accfb509dfc353d8961a936a74b52f93166e74066745785cffc9fc1197dbb04`.
Exit 0; 49/49 original executable scripts; four observed dynamic modules
all served from exact immutable captures; no denied module requests. Actual
renderer raw response accepted in 15,759 ms and dictionary in 12,542 ms
(shared-host elapsed, not latency targets). Real compileStreaming fulfills
with 2,921 exports; actual original instantiate fulfills with 2,921 exports
from 820 real import entries. 655,425,536 bytes allocated; 468 DOM nodes;
zero canvas; no classic errors, tick errors, fatal errors or unhandled
rejections. Nine GET observations; seven socket attempts denied. No live
provider traffic. This does not demonstrate rendered content or cold
continuation.

## Minimum genuine public prototype fixture and next provider gate

A disposable user-owned Figma prototype with two simple frames (large,
contrasting colored surfaces, clear label A/B and one prototype interaction
that navigates from A to B), shared through an ordinary public **view-only**
prototype link that is intended to work while signed out. The owner should
explicitly authorize read-only automated interaction and resumption of this
specific public prototype. No login credentials, account cookies, private
workspace access, editing permission or design publication by the assistant
are required or requested.

The next experiment must create its own normal anonymous provider session
if the provider supports it, with independently verified scoped read-only
authority. At minimum it needs the actual authorized design payload delivered
via the observed same-origin file request and, if required by the provider,
a retained legitimate read-only session transport. Provider feature/bootstrap
calls and socket routes must be scoped and individually classified, never
blanket allowlisted. No extracted account credentials or query/session token
replay, no fabricated payload, no unauthorized socket, no mutation to the
design. The host should keep any legitimate live transport outside the guest
snapshot, preserving operation identity and ordered deliveries; cold restore
must continue the original retained session or explicitly reconcile loss
without silently replaying remote operations. If the provider requires an
authenticated account or does not permit an anonymous session, stop and
report the observed boundary or use a supported provider fixture/export.
A public link alone does not prove access to dynamic API data.

After a genuine scene is available, assert painted canvas/nonempty meaningful
pixels for frame A, click the actual visible prototype interaction to reach
B, retain exact live scene and bitmap through a fresh OS process, and make a
second actual prototype interaction. Record native graphics errors and
measure the renderer's true shader/texture requirements. Merely creating a
canvas, instantiating the renderer or preserving HTML is insufficient.
