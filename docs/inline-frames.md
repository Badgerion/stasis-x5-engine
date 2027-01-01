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
  child. Storage/cookies, network, external scripts, nested workers,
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
grant child storage/cookies, network fetch/XHR, host callbacks, workers,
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
