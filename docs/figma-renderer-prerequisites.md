# Original Figma prototype renderer: concrete offline integration prerequisites

## Scope and verified sources

This audit is static only: the official public prototype HTML, its original bounded
capture of 38 static assets, and two exact original static renderer resources.
No original application source is reproduced in this report. No renderer code
has been executed for this audit; no fake imports, socket traffic, account
sign-in, telemetry, private document operations, session replay or edits.

The original captured app metadata literally specifies both companions at the
same immutable path:

- `https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.js`
- `https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.wasm`

The JS glue was not among the previous original 38 static resources. One exact
anonymous HEAD and one anonymous GET, no redirect, for that original literal
returned HTTP 200, JavaScript Content-Type and gzip. Capture limits were 16 MiB
wire, 32 MiB decoded; actual gzip and decoded sizes/hashes are below. Wasm
capture independently came from the previous strict approved static resource
diagnostic; its existing SHA was rechecked.

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| Glue wire gzip | 199,019 | 7919aa7aba27dbe418e0296ed707f517862b5c4f2af51507862b8d69ecb4a1b9 |
| Glue decoded | 1,362,998 | ed7a69e3f17be2eabd47a49153bf8f0085e727d3e8b0b92026b546f8b70e76de |
| Wasm decoded | 30,411,604 | 825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d |
| Original loader webpack chunk `88922-88ef7377bb853d50.min.js` | 3,679,461 | ed13705074f0ffb0f0e1d8ca86998e6241b1d00aef4960b133779bfdcc854c09 |
| Original separate JSVM webpack chunk `74302-7e27e54270311be7.min.js` | 17,954,900 | a94f401272d7e0e7c9e981004fa88238888c82f65f5ed6a49ef00aeb9d5e6c12 |

Analysis used Acorn's maintained JS parser to extract AST field names,
literal limits, operation names, source positions and counts from unchanged
bytes; a bounded binary section reader independently extracted Wasm import
keys, types, export counts, and the short actual start body. It did not
generate or execute replacement JavaScript. The matching original files
remain only in the local capture.

## Real loader path (not a fabricated renderer wrapper)

The original inline bootstrap creates the companion classic script with
anonymous crossorigin, async load/error completion and the original CSP
nonce, assigns the exact static source and inserts it into document.head.
Independently, it fetches the exact Wasm URL, calls compileStreaming on the
response promise, and records real preloading promises in
`window.FULLSCREEN_PRELOADS`. Those include the script completion, response,
compiled module and compile timing. The inline diagnostic previously saw the
exact Wasm URL; the new static analysis identifies the companion JS literal
and actual DOM loading mechanism.

The real webpack module 892321 (loader chunk above, around offset 974195)
selects the JS/Wasm pair and coordinates preloading, script evaluation,
Emscripten Module configuration, preRun and original app initialization.
It genuinely tries WebAssembly.instantiateStreaming(response, imports),
then an ArrayBuffer fallback; it also accepts a previously compiled Module
and genuinely instantiates that. The imported object is supplied by the
original glue, not fabricated in the webpack loader. A separate webpack
module 865399 in the 17.95 MB chunk uses compileStreaming for the site's own
JavaScript VM, not this renderer. Do not confuse those two paths.

The original separate fullscreen-app preRun can request a 1.5 GiB heap
reallocation conditional on rendering-backend selection. This branch is
not evidence that the prototype-lib starts with or requires 1.5 GiB.
Prototype glue default initial is exactly 16 MiB.

## Exact original imported memory, callback and table contract

Original binary metadata: 820 imports (819 functions and one imported
memory); 2,921 exports (2,920 functions and one table), no exported memory.
The glue's AST object named `wasmImports` has exactly 820 entries, all
identifiers. Comparing key sets to the Wasm import section finds **820/820
matches**, no missing/extra keys. All are under Wasm namespace `a`;
its key `a` supplies the actual `wasmMemory` object, and the other 819
supply original functions (not dummy functions).

- The glue uses a supplied Module.wasmMemory if present; otherwise a
  real new WebAssembly.Memory with initial default 256 pages (16,777,216
  bytes), maximum 65,536 pages (declared 4 GiB limit). The binary declares
  those same min/max limits. It is a nonshared memory32 import. The actual
  runtime allocation cap is a distinct Stasis policy and must be measured,
  not automatically raised to the declared maximum.
- Original memory views derive from the same wasmMemory.buffer:
  Int8/16/32, Uint8/16/32, Float32/64, BigInt64/BigUint64 arrays. The original
  grow routine calls wasmMemory.grow and refreshes views; the old normal
  fixed-length ArrayBuffer detaches according to genuine Wasm semantics.
  Imported memory ownership, host/guest view coherence throughout callbacks,
  growth, old-view detachment and identity across checkpoints are essential.
  Copying just at page boundaries is not sufficient because JS imports read
  and mutate the active memory while Wasm is executing.
- The start function has index 25458 (defined ordinal 24639), 16-byte
  body, no locals or function calls. It performs a bulk memory.fill to zero
  755,836 bytes at a ~2.4 MiB offset of imported memory and ends. This is a
  clear independent real-instantiation milestone, including original active
  data setup and imported memory initialization. It is **not** proof the
  renderer's later initialization functions work or pixels are rendered.
- The glue receives the real instance exports, applies its own original
  signature conversions, links the function exports, and assigns the real
  table export `oo` to wasmTable. It caches actual callable functions
  returned by table.get(index); the table contains 19,767 fixed entries.
  Exact table/index/callable identity, indirect calls, and JS-to-Wasm
  reentry are required. No placeholder callbacks or fake table values.
- All imported function signatures use numeric types. 58 distinct import
  signatures, maximum 13 parameters, 8 imports accept i64 and none
  return i64. Exported functions maximum 47 parameters, none have i64
  argument/result. Wasm-internal types and glue BigInt memory views still
  require correct i64 and numeric semantics.
- Ten actual invoke_* callbacks are function-table invokers: first argument
  index, 2–6 total i32 inputs, five i32 result and five void. They save the
  actual Wasm stack before reentry, invoke the actual table entry, restore
  stack on thrown exceptions, handle numeric Emscripten exception values
  via setThrew(1,0), and rethrow nonnumeric exceptions. The real imported
  longjmp callback throws positive Infinity; the actual Unwind_RaiseException
  callback invokes the C++ throw path. These JS callback exception semantics
  are separate from validating and executing the original binary's legacy
  Wasm EH instructions. Turning every exception into a generic trap breaks
  the actual control flow.

The glue comprises numerous real front-end integration callbacks (not only
WebGL). Static import names include accessibility, prototype/viewer and
common-app hooks, JS value handles, memory debugging, fonts, image/bitmap
contexts, platform info, asynchronous scheduling, DOM/window, clipboard,
WebGPU, WebGL and Emscripten runtime/syscall families. Some will only be
called in certain feature paths, but **all** need correct actual binding.
The glue's initialization installs many application bindings, including
hundreds of init-related identifiers. No inference that all 819 callbacks
execute in the initial public read-only path.

## Graphics requirements exposed by actual glue

The exact glue calls getContext for 2D, WebGL2, WebGL and optional WebGPU
contexts. Static inspection finds 69 different named methods directly called
on GLctx and another dynamic method call. Comparison with the exact
stage-two experimental software WebGL2 implementation's API method keys
finds 57 named matches and 12 missing direct named methods:

- bindBufferRange, uniformBlockBinding, getUniformBlockIndex,
  getActiveUniformBlockName (uniform blocks)
- blendColor, flush, generateMipmap, getAttachedShaders
- stencilFuncSeparate, stencilMaskSeparate, stencilOpSeparate,
  vertexAttribIPointer

Method existence is not full behavior. Present capabilities have documented
limits: single-instance instanced drawing, no uniform buffers, single render
target, limited texture/format/mipmap/shader support and very restricted
extension reporting. Actual glue also handles typed memory uploads, draw
operations, texture readback/updates, WebGL extensions, canvas/image/text and
timing APIs; optional WebGPU and threaded-rendering branches are separate
from the first read-only WebGL path. The full actual calls, shader source,
buffer formats, sizes and values must be measured in real replay; static
references do not prove all functions are used or mandatory for this specific
scene. Unsupported capability must remain truthful.

## Scene data and network/session authority boundary

The original HTML is a publicly viewable no-password prototype with embedded
metadata declaring can_edit=false, can_edit_canvas=false, can_export=false,
link_access=view and proto_link_access=view, existing_session=false.
The initial options contain file metadata, not a self-contained editable
scene. The original early arguments explicitly specify omit_core_data=true,
should_connect_to_multiplayer=true; the preconnect argument shape includes
fileKey, role, oauthToken. Only the key names were recorded; the actual
values are not used, read out or persisted here.

The original inline code constructs a binary WebSocket connection with
real onmessage handling, and has other state Fetch/XHR code. Earlier exact
instrumented stage-two gate recorded two socket attempts, denied by the
empty explicit trusted allowlist, and zero forwarded network requests.
This audit did not contact those sockets, the session/state routes, or
telemetry. Public static bytes are insufficient evidence of actual scene
data: the original app's scene/service protocol must supply the authorized
view-only data in a separate gate. Do not replay captured token values, fake
server envelopes, enable ambient access, or infer a rendered design from
a placeholder/thumbnail. Do not bypass login or edit anything.

## Smallest honest integration sequence

1. Keep existing explicit empty external network/socket allowlist and
   deny telemetry. Add exact immutable companion JS capture to existing
   trusted static source resolver and prove original DOM script load,
   CSP handling, correct load/error event and original preload promise.
   Supply only the exact 30.4 MB decoded Wasm via a bounded hash/length
   checked binary resource path, not via arbitrarily enlarged ordinary
   Fetch or giant JSON arrays. Preserve actual Response bytes and
   compileStreaming/Module behavior and original fallback paths.
2. Maintain opt-in legacy-compatible validator/runtime execution adapter.
   Implement genuine imported memory, exact real function linking, table
   and reentrant JS exception semantics, with bounded aggregate memory,
   compiler, stack/fuel and time policy. Run primary standard fixtures
   plus the unchanged glue's actual load path. Measure original Wasm
   compilation/validation separately from genuine instantiation. For
   real original linking prove 820/820 actual binding, live shared memory,
   initialized bytes, table and actual exports, no stubs; then checkpoint
   at quiescent boundary and verify real object continuity in a new process.
3. Continue original renderer initialization and record API/graphics
   coverage, actual first failures, memory growth and canvas pixels.
   Do not call this design-rendering success until authorized original
   scene data actually arrives and original site renders it.
4. Authorize and separately bound genuinely public read-only scene
   data/session protocol only with an explicit trusted capture scope,
   independent approval for transport as required, and no telemetry or
   edits. If access requires the viewer session, a fresh legitimate
   anonymous/viewer flow or provided authorized local exported fixture is
   required; neither silently supplies Figma parity. No fake data/session
   and no account credential request for this static audit.

No source runtime modifications, no app rendering claim, and no Hollow
integration.
