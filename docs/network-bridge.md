# Asynchronous guest network bridge (Rust and Node hosts)

Stasis implements buffered asynchronous `fetch`, `Request`, `Response`,
`Headers`, `AbortController`, `AbortSignal`, and asynchronous
`XMLHttpRequest` over a transport-independent request queue. There are
no host socket references or transport handles in the guest heap.
The guest Promise, pending descriptor, callback/abort listeners and
request sequence live in snapshotable QuickJS memory.

## Embedder contract

The Rust or Node host supplies a trusted document URL and a durable unique tab
scope, then explicitly polls and completes requests. For example:

```rust
use stasis_x5_engine::*;

let policy = NetworkPolicy::new("https://example.test/app/", "tab-42")?
    .allow_mutations(true); // explicit host authorization for unsafe methods
let mut tab = create_engine(host_table(vec![]), system_clock())?;
tab.configure_network(&policy)?;
tab.eval("globalThis.answer='loading'; fetch('../api').then(r=>r.json()).then(data=>answer=data.value)")?;

let batch = tab.drain_network(&policy)?;
let request = &batch.requests[0];
let snapshot = tab.snapshot_full();
drop(tab);

// Persist the post-drain snapshot and durable operation ledger before
// dispatch. A separate host transport performs/awaits the HTTP request.
// Its result is a NetworkResponse; this example illustrates delivery
// of that already obtained result (not automatic or fake network I/O).
let response = NetworkResponse {
    status: 200,
    status_text: "OK".into(),
    headers: vec![("content-type".into(), "application/json".into())],
    body: br#"{"value":42}"#.to_vec(),
    url: request.url.clone(),
    redirected: false,
};
let mut restored = restore_engine(&[&snapshot], None, host_table(vec![]), system_clock())?;
assert!(restored.drain_network(&policy)?.requests.is_empty());
restored.complete_network(&policy, request.sequence, Ok(response))?;
assert_eq!(restored.eval("answer")?, serde_json::json!(42));
// A stale, duplicate or already-aborted completion is a no-op (false).
```

`drain_network` changes queued requests into leased requests. The host must
durably persist that checkpoint and its own ledger of claimed operation
IDs with request descriptor digests before external dispatch. Never run
any side effect from an unjournaled lease. Restoring the leased state
never re-emits that request automatically, including POST. A replayed
*older* pre-drain checkpoint can still re-emit an ID; the durable ledger
must enforce uniqueness across processes and reject a different payload
under that ID. Stasis does not claim exactly-once HTTP transmission.

`pending_network` distinguishes queued and leased requests on recovery.
If a lease outlived its transport, reconcile the host ledger (or the
server-visible result) before delivering the result. If outcome cannot
be determined, call `complete_network(..., Err(NetworkFailure::Interrupted))`
rather than replaying an unsafe request. `complete_network` drains the
guest Promise jobs via `Engine::eval`. `drain_network().cancellations`
signals cancellation for previously leased requests; queued cancellations
require no host I/O. A completed cancellation cannot undo a remote side
effect already committed. On wake, explicitly call Engine::tick before
delivering results whose deadline could have elapsed; guest timers are
host-clock-driven and do not run while the engine is frozen.

## Egress and credential boundary

A trusted `NetworkPolicy` is checked on claim and completion, with the
same durable scope and canonical document URL expected on restore.
HTTP(S) URLs are parsed with Rust's URL parser, with userinfo rejected.
Same-origin GET, HEAD and OPTIONS are the default; explicit
`allow_mutations(true)` permits POST, PUT, PATCH and DELETE. Optional
`allow_cors_origin` gives exact-origin authorization for simple
credential-free CORS. Preflight-required requests are denied, and allowed
CORS responses are checked for Access-Control-Allow-Origin. Cross-origin
response headers are filtered with the safelist and expose-headers.

The embedding transport is required to enforce its own external egress
policy: vetted DNS responses and pinned IPs (SSRF/rebinding protection),
protocol/time/response size limits, TLS verification and tenant-specific
credential policy. Guest headers cannot manufacture Cookie, Host, Origin
or other forbidden transport headers. The host adds a trusted Origin
header for CORS and never exposes Set-Cookie to guest JavaScript.
The host may attach cookies only according to the validated credential
mode. Set-Cookie processing and cookie-jar persistence remain the trusted
embedder's responsibility. Disable transport auto-redirect and use the
policy's same-origin `authorize_redirect` for each redirect hop; only
follow when request.redirect permits it. Do not follow redirects with
embedded credentials or out-of-scope URLs.

Completed response bodies are byte arrays, not host handles. Limits:
32 pending requests/cancellation reservations shared by the page and all workers;
1 MiB each/4 MiB aggregate outbound payload; 4 MiB
buffered response; bounded header counts/sizes and URL length. Policy and
transport failures reject the guest Promise; non-2xx HTTP responses resolve
into a Response and preserve HTTP status, unlike transport errors.

## Dedicated worker networking (opt-in)

The same buffered Fetch/XHR API executes in the isolated native QuickJS
worker context. Worker promises, AbortSignals, XHR state and timers remain
worker-owned guest heap objects. A native bridge transfers only plain
request/response data to and from the owning page's broker; it does not
register arbitrary application host functions or open sockets in a worker.

Enable dedicated worker networking explicitly on the trusted host policy
before configuring the tab:

```js
import { createEngine, NetworkPolicy } from 'stasis-x5-engine';
const policy = new NetworkPolicy('https://example.test/app/', 'durable-tab-42')
  .allowWorkerNetwork()
  .allowCorsOrigin('https://api.example.test'); // optional exact CORS origin
const tab = await createEngine();
tab.configureNetwork(policy);
```

Rust uses `.allow_worker_network(true)` (and the existing
`.allow_cors_origin("https://api.example.test")?` if required). Worker
networking is disabled by default; without this opt-in, worker Fetch rejects
with `NotSupportedError`. The trusted host checks worker authorization on
each drain and completion even if page code modifies its guest-visible
configuration. Same-origin, allowed method, credentials, exact-origin CORS,
header/body constraints and response visibility rules continue to apply.
A worker cannot grant itself an origin or select a network sequence/scope.
The script URL is checked against the owning canonical document origin;
HTTP(S) requests in a Blob worker must use absolute URLs. No `blob:` HTTP
transport, cross-origin worker entry scripts or network preflight is implied.

Page and worker routes use one monotonically increasing sequence allocator
and durable tab operation ledger. A worker request's drained descriptor
includes optional `worker: { id, url }` (Rust `worker: Option<WorkerNetworkOrigin>`),
for attribution; its `operationId` remains `scope:sequence`. Worker-relative
request URLs resolve against the worker script URL, not the page base; host
validation rejects malformed relative worker targets. No network transport
is run automatically. The existing `drainNetwork`/`drain_network`,
`completeNetwork`/`complete_network` and pending/cancellation APIs serve
both worker and page without separate polling, including module workers
waiting in top-level await. A completed worker Promise may enqueue a worker
message; call `tick` to advance normal cooperative delivery.

A worker abort or XHR timeout withdraws its pending operation; if already
leased, one cancellation record is generated. The broker checks native worker
liveness when inspecting, draining or completing routes, so worker `close()`
or main `terminate()` removes outstanding unclaimed requests and marks
leased operations for reconciliation even after restoring a checkpoint.
Completion of a canceled or dead worker route returns false and cannot
revive that worker. Cancellation is not rollback of external side effects,
and the same durable ledger requirement applies to worker requests. The
global pending plus reserved-cancellation bound prevents mass worker
termination from overflowing a drain batch.

## Current scope

These APIs are asynchronous; they support ordinary buffered text, JSON,
typed-array/ArrayBuffer, URLSearchParams and the guest's text FormData
requests, plus text/JSON/arrayBuffer response readers, clone/bodyUsed and
XHR readyState/status/events. Abort and timer-driven timeout survive in
the guest. Network I/O must run outside the QuickJS runtime so it can be
suspended while the host works.

Not claimed: browser-exact streaming/ReadableStream, WebSocket, EventSource,
Service Worker, response Blob/File/FormData, full CORS preflight, HTTP
cache/redirect network implementation, full navigation/location semantics,
and browser credential-store integration. These require separate browser
shell capabilities, not dummy success implementations. Both native Node and
Rust hosts apply the same trusted authorization and lease contract; the
worker surface currently supports the same buffered body/response subset
except DOM-specific FormData and streaming APIs.

Tests in `crates/stasis-x5-engine/tests/network.rs` cover controlled promise
completion after cold snapshot, duplicate completion, leased POST non-replay,
queued and cancelled restore, XHR observable states, binary bodies, policy
denials, CORS, and an actual loopback HTTP fixture with the guest destroyed
during I/O.

Worker-specific regressions: `node --test test/worker-network.test.mjs`
covers actual loopback HTTP transport in a fresh OS process after all page
and worker leases are snapshot-persisted, worker data and outbox continuation,
module-worker startup, Blob origin capture, response cookie filtering,
authorization denials, abort, close/terminate and XHR timeout. Optimized
`cargo test --release --locked -p stasis-x5-engine --test worker_network`
covers Rust and Node → Rust → fresh Node pending network routes and
worker module continuation. Neither guest automatically repeats HTTP.

### Host table lifecycle

The Node host copies the caller-owned mapping of own function names before
any asynchronous Wasm instantiation or snapshot check. A retained callback
in the guest keeps its numeric host ID; mutating the JavaScript host mapping
mid-lease can no longer redirect that ID. Restore or pool checkout explicitly
captures a new mapping with the same table shape, and callbacks in that
snapshot then invoke the new authorized tenant closures. Node and Rust both
reject names with embedded NUL or reserved native capability names, and
Rust additionally rejects duplicate registrations. Functions and the data
they themselves close over remain trusted embedder code; the capture does
not make a closure immutable or authenticate snapshots. A host pool and
snapshot registry must be operated by trusted code, with access control on
snapshot bytes and no reuse of another tenant's authorized snapshot.
