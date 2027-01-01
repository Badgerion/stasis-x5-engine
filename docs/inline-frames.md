# Snapshotable opaque inline frames

Stasis supports script-enabled and inert sandboxed `iframe[srcdoc][sandbox]`
without `allow-same-origin`. Each supported frame is a distinct QuickJS
context in the same snapshotable native runtime, with an independent DOM,
globals, prototypes, timers, native text/layout hooks, and data-only message
queues. No page JS functions or host objects cross the context boundary.

- Frames are started cooperatively at a tick; DOM lifecycle and the iframe
  load event fire after the embedded inline classic scripts run. The
  `allow-scripts` sandbox token is required to run parser scripts.
- The opaque child origin is `null`; parent-to-child messages use `*`, and
  child-to-parent messages require `*` or the parent's exact origin. Dispatch
  uses structured clone and the stable source proxy for that frame.
- A frame's `contentDocument` is null; the opaque window proxy exposes only
  `postMessage`. The child similarly has a restricted parent/top proxy.
  Navigation by changing srcdoc/sandbox/src, detachment, or explicit
  reinsertion retires the context and invalidates the old proxy and queues.
- Resources and application host functions are **not** exposed to the
  child. Storage/cookies, network, external scripts,
  same-origin access, frame URL navigation, popups/form transport, nested
  frames, and CSP execution semantics beyond refusing inline script startup
  with a frame CSP meta tag are not implemented. Inline frame modules
  requiring external sources consequently fail instead of gaining an
  implicit fetch capability. Native layout and entropy are reserved bounded
  capabilities, not user callbacks.
- A trusted embedder (not JavaScript running in the parent/child page) may
  use Node `engine.evalFrame(id, code)` or Rust `engine.eval_frame(id, code)`
  to interact with the realm, inspect its actual DOM, or drive a click.
  Live frame IDs can be discovered through `engine.eval('__stasisFrameIds()')`.
  The native WASM export rejects dedicated workers and retired contexts.
- The frame source/bootstrap and message bytes, concurrent realms, native
  execution, and cooperative checkpoints are bounded. Frames share the
  existing dedicated-context capacity, and the main JS frame registry
  admits up to eight active inline contexts. The native binary/bootstrap
  fingerprint changes, so previously saved incompatible heaps are refused.

Regression tests cover separate DOM/global state, origin/source matching,
stale routes, inert script blocking, no parent/network/storage capabilities,
live listener closures and messages over cold restoration, and the exact
same WASM image restored across Node/Rust/Node.

A separate actual-compiler regression compiles an authored Svelte component
with the installed official Svelte compiler, bundles its real client runtime,
and posts that bundle through the frame message channel. It verifies bound
input, native heading geometry, click counter, exact DOM identity and counter
continuity across a fresh process, then sends a newly compiled component and
verifies a fresh reactive mount. This fixture is not the deployed playground's
own WASM-dependent bundler. The deployed December 31 public playground
successfully fetched its real version metadata and Svelte npm tarballs
through the opt-in anonymous CORS broker, then requested its wasm-bindgen
parser (`bindings_wasm_bg-*.wasm`). [Nested WebAssembly](nested-webassembly.md)
now executes that actual parser in the dedicated Worker realm. The live
playground produced and mounted its original compiled preview, and the
iframe's counter resumed in a distinct process. A real editor-triggered
recompilation subsequently rendered Hello restored! and the new button
worked. No precompiled fixture
substitutes for that application's worker.

The actual public playground's Result srcdoc startup and original parent
message handshake separately pass after cold restore: the real injected
style element, message listener and focus handlers are retained, and the
site's own `catch_clicks` command installed a child body click handler. Run
`node bench/realworld/svelte-frame.mjs` after capturing and freezing the
playground with the matching build and default anonymous read scope.
This check does not assert a compiled heading.

## Explicitly authorized external document navigation

External HTTPS `iframe[src]` now uses an opt-in **capture** boundary, not a
network client. By default external frames still have no live context.
A host must explicitly approve exact document URLs and return the original
anonymous public HTML response, including response status and headers,
plus the precise resource bytes it approves. Example:

```js
import { createEngine, frameResolverHostEntry } from "stasis-x5-engine";

const url = "https://example.test/frame.html";
const host = frameResolverHostEntry([url], requested => ({
  url: requested, status: 200,
  headers: [["content-type", "text/html; charset=utf-8"]],
  html: "<button>Example</button>",
  allowScripts: true,
  resources: {}, stylesheets: {},
}));
const e = await createEngine({ host, pool: false });
// Same host-table key must be present when restoring; the host callback
// may narrow or deny future navigations without reloading a saved frame.
```

The Rust host exposes `frame_resolver_host_entry(&[String], SharedFrameResolver)`
with the same JSON response contract and explicit URL allowlist. Stasis
does not fetch, redirect, follow cookies, or send ambient HTTP credentials.
The embedder must obtain captures anonymously, enforce its own network
egress/DNS policy, and supply the actual response metadata. The helper
canonicalizes/validates exact HTTPS URLs, refuses credential-bearing
URLs, malformed headers, non-200 and redirected responses, non-HTML
content, X-Frame-Options, CSP response headers, or content disposition.
Security headers whose semantics are not implemented are intentionally
refused rather than bypassed. CSP meta markup disables startup scripts.
Script execution requires both the trusted capture's explicit
`allowScripts: true` and any existing iframe sandbox's `allow-scripts`.
The owner page cannot invoke the capture callback directly: the
bootstrap captures/deletes its global property before application scripts;
the closed navigation counter (128 attempts per guest) remains in the
snapshot. The host helper authorizes URLs independently of guest checks.
Capture size is capped at 512 KiB including metadata and explicit
resources, at most 128 URL entries per resource map. No resource reads
are implicit. Script resource addresses are exact, missing sources and
unsupported script integrity requirements fail; supplied stylesheets are
matched to link URLs. Native parser and layout are bounded separately.

External frames have their own actual document URL, DOM, native layout
viewport, global, module registry, closure state and asynchronous message
port tasks. A normal external frame uses its URL tuple origin;
`sandbox` without `allow-same-origin` preserves an opaque effective
origin (`self.origin === "null"`, even though the URL's own
`location.origin` remains its URL origin). Parent/child messages perform
targetOrigin checks; '*' works, and the default '/' only matches equal
nonopaque origins. Event origins and sources correspond to the actual
sender. Same-origin external frames are still separate realms and expose
a conservative messaging-only proxy, not shared DOM or JS object
references. Cross-origin, sandboxed and same-origin capture paths do not
grant child storage/cookies, ambient network fetch/XHR, host callbacks,
nested frames, ancestor navigation, or popups. This is not full iframe
browser parity.

External classic parser scripts run in the child and captured deferred
classic/module scripts use their real guest runtime. Lifecycle becomes
interactive before deferred work and complete after it settles; frame
load is delivered asynchronously after actual startup. Pending parser
module startup is bounded by cooperative turns. Dynamic scripts may
use captured source URLs only, never an implicit network loader.
Parent `src` changes (including reassignment) and child
`location.assign` / `replace` / `reload` / `href=` request an approved
new capture and retire the old realm. A child may navigate only itself,
and its `iframe.src` attribute remains the original parent-requested
value. A new realm gets a new proxy; stale old proxies do not deliver
messages. Navigation history, hash-only semantics, nested browsing
contexts and general asynchronous frame network IO remain unsupported.
A saved live document does not call the capture resolver to resume;
only new future navigations use the currently attached host policy.

Regression coverage: exact allowlist, malformed header/redirect/size
rejection, same-origin vs cross-origin and opaque sandbox event
origins, actual captured classic+module script graph and CSS geometry,
inert scripts/handlers under sandbox and CSP, no host/network/storage
capabilities, new and queued messages across cold restore, old proxy
retirement and changed (narrowed) restore authorization.

Actual MDN external navigation gate (no source or DOM substitution):

```sh
node bench/realworld/mdn-external-channel.mjs freeze
node bench/realworld/mdn-external-channel.mjs restore
```

The public [MDN multimessage demo](https://mdn.github.io/dom-examples/channel-messaging-multimessage/)
uses its original `iframe src="page2.html"` and both original documents'
scripts. The exact URL capture is invoked once. The actual child adopts
the transferred port, both parent and child send messages, and a cold
snapshot preserves the original parent button, child list, window proxy
and pending message. A new process continues the conversation with no
capture resolver call. Initial observed snapshot 1,494,599 bytes,
240 ms cold restore; these are observations, not a controlled benchmark.

### Actual Sandpack upstream bundler startup and console protocol

```sh
node bench/realworld/sandpack-bundler-frame.mjs freeze
node bench/realworld/sandpack-bundler-frame.mjs restore
```

A standalone cross-origin parent fixture loads the real public
`https://786946de.sandpack-bundler-4bw.pages.dev/` bundler URL configured
by the React documentation, with its actual 477-byte HTML entry and
unaltered runtime (3,648 bytes) and application (393,814 bytes) scripts.
The original upstream bundler posts its real `initialized` message
with authentic origin/source and reports load. The test then drives its
existing `register-frame` and `evaluate` console message protocol;
the actual upstream listener returns a successful console result 1,
with the correct registered frame ID. Freeze with a pending second
command; a distinct process restores the snapshot, receives result 2
and obtains result 3 from a fresh command using the original iframe
proxy and preserved application registration. The observed snapshot
was 2,514,125 bytes, restored in 724 ms, no host resolver calls
on restoration and no frame errors. Captured asset hashes are checked.
This **does not** prove npm compilation or the React docs' nested
Sandpack client hydration: it independently verifies the authentic
bundler's startup and interactive cross-origin console workflow,
and does not force the site's dehydrated component to mount.

Optional bounded compile diagnostic:

```sh
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/sandpack-bundler-frame.mjs compile-diagnostic
```

This sends the actual upstream `compile` message with the React template,
a dependency-free package.json and a small DOM-writing entry. Within 60
explicit cooperative turns, the real bundler reports compile start and
initializing, completes its file-system and integrations initialization,
then fails while initializing/registering its preset transformer: the
public application calls the iframe's nested Worker constructor. Stasis
deliberately denies Workers in isolated external frames. The recorded
error stack reaches that denial from
`index.af0b290c.js:1149:2595` and `registerTransformer` at
`1353:574`. No compiled output appears in the root, and the diagnostic
returns `COMPILE_NOT_PROVEN` (not a successful feature gate). An explicit
isolated child-frame worker/resource policy is a distinct next capability;
it should not be achieved by suppressing the error or weakening frame
IO isolation.


## Frame-owned dedicated workers

Script-enabled isolated external and opaque srcdoc frames may create
dedicated classic or module Workers. Each worker belongs to its actual
native frame ID, not a JavaScript-provided owner/route. The parent window
and sibling frames cannot send, take, step or terminate that worker by
guessing its native ID. Worker replies and transferred MessagePorts are
allocated in the owning frame's realm. Removing or navigating a frame
retires its worker contexts, queues, pending jobs and port capabilities;
the replacement receives new IDs and a new source registry. Main workers,
frames and frame-owned workers still share the existing 16-context cap.

There is no new network authority. A frame-owned worker has no native
worker network submit/cancel broker and cannot access the parent page,
sibling resources, parent module registry, external classic-import host
resolver, storage, sockets or nested workers. Blob worker URLs are local
to the frame (including opaque `blob:null/`), and revoked URLs cannot
start new workers. The captured code for a worker created before revocation
remains valid. External worker entry URLs must match the captured frame's
tuple origin; module dependencies must also be same-origin. A classic
import may access only an exact host-captured source URL. Relative imports
from a Blob entry remain unsupported.

A host may include optional `workerResources` in an approved external
document capture. This is a separate mapping of exact absolute HTTPS
script URLs to anonymous captured source text for that frame's workers.
Ordinary HTML, CSS and parser resources retain their original 512 KiB
bound; worker resources are not exposed to parser/dynamic module loading.
Worker source maps allow at most 32 entries, 8 MiB per resource and
16 MiB per frame (serialized source bytes), with a 32 MiB native
aggregate across active frames. Native code copies them as data into
the owning context, separate from executable bootstrap source. New
navigation uses a new capture; already loaded frame resources are guest
heap data and do not call the host again on restore. Existing classic
import attempt/byte limits and the 8 MiB worker entry cap also apply.

The worker tests check classic and module imports, opaque Blob workers,
frame-local structured messages and MessagePort transfer, denied ambient
network access, cross-frame raw-ID attacks, parent-resource isolation,
retirement and cold queued-message/closure continuity. A Node/Rust/Node
test exercises the same native snapshot through both host implementations.

### Actual Sandpack compiler worker cold-restore gate

```sh
node bench/realworld/sandpack-babel-worker.mjs freeze
node bench/realworld/sandpack-babel-worker.mjs restore
```

The actual public Sandpack Babel transformer (2,567,270 bytes,
SHA-256 `aaecdc5f4045ca68440c08674b66599e764560f07ba5c1bc209606fa08e95749`)
and its actual same-origin runtime (3,587 bytes,
SHA-256 `25269dbdcc24271a287d8c47261651f95ce97512450af220a2eed2df5ca836fd`)
were captured by exact HTTPS address. In an isolated fixture frame the
unaltered transformer receives its own upstream WorkerMessageBus
`transform` requests, transforms genuine TypeScript into CommonJS with
source-map output, and preserves the original Worker object across
cold restore. The observed freeze response 41 and queued response 42
are joined by a newly requested response 43 after restore, with zero
resolver calls or worker errors. Observed snapshot: 7,324,163 bytes;
cold restore: 2,838 ms (not a controlled benchmark).

With the same worker capture, the full original Sandpack bundler frame's
optional compile diagnostic now moves past Worker initialization to
`initializing`, `installing-dependencies`, and `done`. It still does
not render a compiled heading or produce a successful compile result.
The actual bundler attempts GET six times at its external dependency
tree URL
`https://sandpack-cdn-staging.blazingly.io/dep_tree/NSh7ImNvcmUtanMiOiIzLjIyLjciLCJyZWFjdC1yZWZyZXNoIjoiXjAuMTEuMCJ9KQ==`
(core-js 3.22.7 and react-refresh ^0.11.0). This is denied by the
frame's existing no-ambient-network policy. The diagnostic records the
real requested URL and error, and returns `COMPILE_NOT_PROVEN`. Explicit
anonymous frame data/network authorization is a separate capability;
the worker gate is not a claim of full Sandpack preview parity.

### Exact anonymous captured GET data responses

For public app data whose original bytes are available to the trusted
embedder, an approved frame capture can also contain optional
`responseResources`: a mapping keyed by exact absolute HTTPS URL,
where each entry is `{url,status:200,headers,bodyBase64}`. The supplied
bytes must be anonymously captured, decoded HTTP response bytes (e.g.
the actual binary MessagePack response); no redirect or request
transport is provided. Host helpers verify canonical credential-free
URLs, exact original response URL/status, valid header tokens,
canonical base64 and CORS authorization for the captured document
origin. Credential-dependent Vary responses and private cache policy
are refused, and cookies and transfer/content-encoding headers are
not surfaced.

The frame's local `fetch` looks up only those preapproved captures,
checks its actual origin (including opaque sandbox origins), permits
GET without body, custom request headers or credentials:"include",
and constructs independent binary Response objects. Requests outside
the map, unsupported methods/options, opaque frames without matching
CORS, XHR and all network broker/transport APIs remain denied.
There is never a host request on fetch or restore, and workers do
not inherit the frame's data map. The default same-origin credential
mode is served from anonymous bytes only, with no ambient cookies or
authentication; cross-origin headers are conservatively CORS safelisted.

Bounds: 64 data captures, 1 MiB decoded body per response, 8 MiB
serialized data map, 16 MiB combined worker/data map per frame and
32 MiB native active-guest aggregate. A frame's 128 read attempts
and 32 MiB cumulative encoded-body delivery budget survive restoration.
Host captures are reauthorized on new navigation, while a saved frame
uses its original capture from the heap. Tests exercise binary byte
identity, origin restrictions, request option denials, header filtering,
host validation and cold pending-message continuity.

### Actual original Sandpack bundler dependency installation and evaluation

The former compile diagnostic is now positive with the original
Sandpack bundler HTML/runtime/application and original Babel worker.
In addition to the worker and its runtime, the actual Parcel worker
manifest names the two React-refresh plugin chunks
babel.c9f0a191.js (12,981 bytes, SHA-256
20cd71f705d658c26ede85a21ec4b557e631edc9ddefe8fb7bac5dd8353bf645)
and babel.1255bdd3.js (486,156 bytes, SHA-256
6e8dd64e2fb3fe819f0b21f8d37cf9cab584577038b5d4a8673b11ac983785c8).
These are exact captured worker resources.

The three exact public CDN responses required for the fixture are
the actual binary dependency tree (53 bytes, SHA-256
538cc9ed7c3de6c7941a2cfe3fd8412a03865acdd502b99d701c96e5d6782159),
core-js 3.22.7 package (771,845 bytes, SHA-256
3151a055b2858bc8f8c33f4d7866c9a592eb9cafa2a7210516608d66155c007f),
and react-refresh 0.11.0 package (18,954 bytes, SHA-256
e210d130000341ec5788ebd3d04188200903af16e25fb966bc028df805498c41).
The host obtains anonymous HTTP 200 bytes with wildcard CORS and
supplies these exact URLs. The app performs its own binary dependency
decoding, module installation, Babel transformation and evaluation.
Its genuine protocol reports initializing, installing-dependencies,
transpiling, evaluating, success and done; the actual evaluated root
renders Hello from Sandpack. No vendor code or response substitutes
are used. Sixteen bounded microtask checkpoint errors are explicitly
recovered without increasing execution limits; no upstream error is
reported. This standalone upstream gate does not by itself establish
React documentation's own Sandpack client hydration.

The strict interactive compile-freeze / compile-restore modes send
source containing a heading, button and genuine JS closure through
the same upstream compile protocol and assert real DOM and upstream
success. The initial plain-module variant completed in 30 turns,
froze 25,592,403 bytes with button counter 1 and a queued upstream
evaluate click, then restored original proxy/button identity and
counter 1→2→3 via pending and fresh clicks. It also demonstrated that
the vendor correctly requested a full reload for the non-HMR module
on incremental compile, and the narrowed capture policy correctly
denied the new frame. The strict fixture therefore uses a normal
self-accepting app module (`module.hot.accept()`) to exercise the
actual incremental compilation path without forcing a vendor reload.

Strict actual full compile/cold resumption gate:

```sh
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/sandpack-bundler-frame.mjs compile-freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/sandpack-bundler-frame.mjs compile-restore
```

The self-accepting app module passed both phases. The unchanged upstream
compiler mounted Sandpack initial after 30 cooperative turns, including
16 recoverable bounded microtask checkpoints, then the real button
listener produced counter 1. Freeze captured 25,475,320 bytes with one
queued upstream console-evaluate click. A distinct process restored in
8,342 ms under concurrent test load, retaining original iframe proxy,
original DOM button, and closure; queued click changed 1→2, a new click
changed 2→3. The genuine incremental compile/HMR protocol then mounted
Sandpack restored in 20 turns with zero checkpoint errors; the new
button worked (0→1). There were no upstream error messages, frame
errors or resolver calls on restore, and the new host allowlist was
empty. These are observations, not a controlled performance benchmark.
The actual original standalone bundler is now proven for this workflow;
arbitrary npm dependency capture and the React docs embedding UI are
not implied.

### Bounded pressure-only queue relief in frame-owned workers

The native worker step also accepts an internal boolean pressure mode.
It still authenticates the actual owning context, does not run an idle
child solely because another queue is busy, and does not execute
unrelated frame or dedicated-worker timers. A frame pressure step
alternates eligible parent-to-frame inbound messages with its own
dedicated-worker pressure pump. That pump usually delivers already-produced outgoing replies first.
When an authenticated child inbox is high (at least 32) and its outbox
has room (below 96), pressure instead services input without dispatching
an owner callback that could immediately post more input. Each host pressure
eval has a real microtask checkpoint; queue-count metadata is owner-checked. Ordinary ticks retain their
timer/message scheduling and existing queue/byte/realm bounds.

A targeted snapshot regression queues 40 messages, each with a
synchronous and a Promise-microtask reply, plus two outer frame
messages. It verifies exact FIFO order across separate pressure evals
and restoration, denied raw cross-owner step IDs, and that unrelated
frame and worker timers do not run until an ordinary tick. This native
pressure-specific test passed against the rebuilt guest.

### Bounded capture admission and pool regression

Before copying/encoding a host-approved frame response, admission now
checks raw UTF-8 HTML and aggregate source/data bytes as well as the final
encoded JSON envelope limits. Rust counts the encoded bytes through a
bounded writer instead of constructing a complete temporary serialized
buffer or cloning the combined resource maps. Neither host raises any
existing document, worker or captured response quota. Escape expansion in
JSON is still checked against the final wire-size ceiling.

The Node multi-tenant integration test (`test/frame-data-resume.test.mjs`)
uses a single retained 16 MiB instance and three explicitly different
resolver closures for the same approved frame/worker/data URLs. Every
fresh lease starts without the preceding lease's globals, storage or
frames. Each snapshot retains only its own data, original worker closure,
and pending message; reverse-order restoration with a narrowed resolver
continues each worker independently, without resolver calls. In one local
shared-compute run, all six leases hit that one pool record, no fallback
occurred, and snapshots were 1,646,068 / 1,646,043 / 1,646,003 bytes. Setup
including capability capture, worker interaction and freeze took
993 / 588 / 1,346 ms and restore plus worker continuation took
224 / 122 / 112 ms respectively. These small controlled fixtures measure
correctness and local cost, not production concurrency, hard wall-clock
SLA, or OS process isolation. Public captures must still be truly anonymous
and authorized by the trusted embedder; snapshot bytes belong to that
session and must be protected by the host's access-control layer.
