# EventSource: anonymous bounded host stream and resumable guest identity

Stasis exposes the main-document EventSource interface. The guest holds
EventTarget/listener identity, readyState, close, open/message/error and named
message callbacks, last-event ID, reconnect delay and a monotonic delivery
cursor in its portable snapshot. The stream itself is **not** magically
serialized: a separately admitted trusted Node host object owns its native
HTTP connection, stream parser, UTF-8 decoder, reconnect authorization and
bounded ordered queue. Browser automation hosts can opt in on exact routes;
without the adapter, EventSource fails closed asynchronously, does not fetch
or reconnect, and cannot reach provider or analytics endpoints.

```js
import {createEventSourceTransport} from 'stasis-x5-engine/eventsource';

const transport = createEventSourceTransport({
  documentUrl: authorizedDocumentURL,
  anonymousEventSource: true,
  // Exact canonical path AND exact query, previously authorized by caller.
  routes: ['/exact/authorized/anonymous-stream?resource=approved'],
  allowReconnect: true, // opt-in; false by default
  // Use the identical scope if a trusted NetworkPolicy is already configured.
  scope: trustedTabScope
});
await transport.configure(newEngine); // before page scripts; never reconfigure restore
// Application's own EventSource constructor/listeners execute normally.
await transport.service(newEngine);
const image = await newEngine.snapshotFull();
await newEngine.close(); // supervised example
// Keep the original transport object in the host while the guest is stopped.
const restored = await manager.restore(image);
await transport.service(restored);
// Service calls do not wait for stream EOF or reconnect delay.
```

The same methods work with direct StasisEngine and isolated supervised
StasisHostSession. Do not service concurrently with other guest operations.

## Authority and delivery semantics

- Anonymous GET only; exact same-origin canonical route admission. No ambient
  cookies, authentication, authorization headers, redirects, proxy Agent,
  credential import, cross-origin network, or connection to a route the user
  has not authorized. `withCredentials:true` is rejected. Default HTTPS
  verified transport; explicit numeric loopback HTTP test option only.
  This is not a general arbitrary-host SSRF filter; trusted embedding must
  authorize origin and DNS/endpoint policy before admission.
- Host configuration has random independent fingerprint pinned to the exact
  guest document and scope. A freshly constructed adapter with the same
  scope cannot attach to an old guest. Host authenticates the scope,
  fingerprint, URL, generation and guest delivery cursor before each service.
  Opening is leased before dispatch; the same leased stream in a restored
  image is reattached to its retained host record, not reconnected.
- Real UTF-8 decoding across byte chunks; CR, LF and CRLF line handling;
  data lines concatenated with newlines; custom event names, empty data,
  persistent last ID, ID-only frame commit, empty ID reset, NUL ID ignore,
  retry field validation, comments and unknown fields. The host supplies
  source origin and retained lastEventId to actual MessageEvent objects.
  Incomplete events at EOF are not dispatched. HTTP 204, non-200, wrong
  media type and redirects terminate rather than silently follow/retry.
- Reconnect only when explicitly admitted, after a disconnect's error
  callback and bounded retry delay. Last-Event-ID is encoded as UTF-8 bytes
  in request headers if nonempty; no other credentials. The server is
  responsible for deciding what new events to return. Repeated application
  IDs intentionally remain valid SSE messages (ID is not a unique message
  key). Host guards against re-delivering its own already consumed sequence
  records, not server-side deliberate re-emission.
- Host commits the delivery cursor before guest dispatch and guest commits
  before app callbacks. A stale older image or an uncertain IPC acknowledgement
  cannot re-run a delivered callback: it fails closed and retires that
  transport, rather than resurrecting an old socket or replaying data.
  This is at-most-once host delivery within the retained adapter lifetime,
  not remote exactly-once semantics or guaranteed recovery of effects after
  host loss. Guest callers must save the current image and retain that exact
  adapter. If the host process dies, the old stream is unavailable; no
  implicit reconnect/replay is authorized.
- `close()` immediately closes the guest object and next service disposes
  its socket; no synthetic error on normal close. `revoke()` destroys all
  held sockets, discards pending events, and next service fails closed.
  Already dispatched callbacks cannot be undone.

## Bounds and upstream code

Defaults: max 64 tracked source identities for lifetime (512 ceiling),
4 simultaneous registered streams (8 ceiling), 4 connection generations per
source (32 ceiling), 64 queued transport records / 256 KiB per stream
(256 events / 4 MiB ceiling), 64 KiB per event (1 MiB ceiling), 16 MiB per
connection generation (64 MiB ceiling), 120 seconds per generation
(600 seconds ceiling), minimum reconnect delay 1 second and maximum 30
seconds (configurable). Admit at most 8 live guest EventSource objects.
Overflow terminates the connection and clears pending records without
replay; bounded batches deliver at most 16 records per stream per service.
HTTP parser has a 16 KiB response-header ceiling. Compressed streams are
rejected; no unbounded decompression. Logical quotas are not RSS bounds.

The [HTML SSE standard](https://html.spec.whatwg.org/multipage/server-sent-events.html)
defines the wire and event semantics. We reuse genuine
[eventsource-parser 3.1.2](https://github.com/rexxars/eventsource-parser/releases)
Node18-compatible pinned distribution, MIT license copied beside the
vendored file. NPM tarball integrity
`sha512-/5t4SYyW9BKNYLq0xUpyZlEILwcKHo60oz4fQWIUuLiWuP1rCOfEj+yKX2Yby2dgwFW+Uz3mGPN+VUKIXq+FYA==`;
upstream unmodified dist/index.js SHA-256
`99499188c3e790040813f4107325064e7bde2a66f8876329490637c29ce49de8`.
Minimal patch: add onId at all three event-dispatch paths, including ID-only
blocks (upstream 3.1.2 resets its per-message id and doesn't emit id-only
blocks); host retains the last committed ID independently. Remove the
old raw-three-byte BOM matcher because native streaming TextDecoder already
implements the decoded UTF-8 BOM handling. Upstream source map reference is
removed; no runtime dependency install is required.

This is a bounded main-realm implementation, not unrestricted browser
EventSource parity. Dedicated workers/iframes require their own explicit
transport authority and are not yet exposed. Host pumping, anonymous-only
transport, no redirect following, scope/route admission, bounded retries and
fail-closed overflow are deliberate. The asset is part of guest bootstrap
fingerprint; old images with differing bootstrap are incompatible as usual.
No guest compiler, DOM or native Wasm rebuild is required.

## Tests

`npm run test:eventsource` runs actual numeric loopback HTTP only.
The first fixture holds an actual SSE connection through cold process
restoration, sends UTF-8 bytes split across writes and a multiline custom
message while the guest is stopped, observes exact source/handler identity,
then physically reconnects with an ID committed by an ID-only block and
server-selected retry. It verifies NUL ID ignore, empty ID reset, callback
order, no ambient credentials, an older snapshot that cannot replay
delivered callbacks, and revocation. Separate actual loopback fixture tests
unconfigured/cross-origin/credential/path/query denial, redirects, 204
termination, overflow, per-event bound, explicit close and wrong-host loss.
No provider, analytics, Figma or user account endpoints are touched.

Latest exact Stage3 base `978d6bb7c633a5ea8fbdd3d39a87ca74f887c644`: 3/3
tests pass (22.78 s). Real separate guest process IDs 21→33→45; first
snapshot 2,471,659 bytes and second 2,471,045 bytes; two real connections
(initial retained stream and explicit reconnect); nine callbacks including
empty-data message; actual reconnect header resume-9; old snapshot replay
refused, no duplicate custom callback; final queue and active streams zero.
Bounded fixture records only five requests (/redirect, /stop, /overflow,
/oversize, /active). Additional revocation race test revokes after guest
lease reservation but before physical connect and proves zero requests.
Pack dry run verified adapter, types, guest asset and upstream MIT notice.
Original native guest.wasm SHA-256 remains
`731eee558dcb06c5fcce1316ba47184b86703fae65b6901554d68edc6e485df5`.

Related Node regression: original exact Stage3 bootstrap independently
reproduced the pre-existing 16 MiB isolated-heap creation OOM. Applying
the separate bounded-bootstrap-phase fix (upstream integration 9fecf0a)
with EventSource gives 20/20 passing related tests (78.36 s), including
all three new SSE gates, WebSocket and network leases, host supervision,
and the original 16 MiB/64 MiB isolated heap admission check (48,889,856
byte expanded guest memory, 2,390,719 byte snapshot). This is an explicitly
matched post-phase candidate, not evidence from mismatched guest images.

Original publicly captured Figma prototype bootstrap diagnostic (not a
render/session claim): same EventSource + phase candidate, approved ignored
manifest/HTML and all exact original source hashes, local immutable English
dictionary and prototype glue replay, all other network/provider/session/
analytics and socket attempts denied. ACTUAL_FIGMA_GATE_PASSED_BOOT_UNVERIFIED,
49/49 original scripts OK, classicErrors empty (prior EventSource missing
global no longer occurs), original supported gate true, 474,415,104 guest
bytes. No canvas. Two not-yet-replayed immutable chunk requests and the
deliberately denied provider realtime-token transport remain explicit
boundaries. This diagnostic does not contact live provider endpoints or
authorize a real session. Proven SSE functional transport remains the local
loopback fixture, not the Figma application.

Native host proof: the same guest EventSource asset is included in the
identical bootstrap phase/order for Rust and Node. Independent locked
cargo test -p stasis-x5-engine --test eventsource_resume passed 2/2 on the
phase-corrected candidate (74.60s actual tests after a fresh debug build).
The native guest exposes matching state/constants and denies an unconfigured
stream without external transport; its callback state remains unchanged
through cold snapshot. An actual Node snapshot with pending denied
EventSource callback was restored in Rust, callback dispatched once, then
Rust snapshot restored in Node with original EventSource object identity,
CLOSED state and exact one callback. No ambient Rust adapter or actual
external endpoint is used.
