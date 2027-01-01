# Snapshotable transferable message channels

Stasis implements `MessageChannel` and its entangled `MessagePort` pair
in main, dedicated Worker and opaque sandboxed inline-frame realms. The
native broker, endpoint ownership, queued bytes, task ordering and JS
handlers live in guest linear memory, not host sockets or an external
event loop. The same guest heap resumes in another process with ports
and messages still in flight.

The receiving queue initially is disabled. `start()` or assigning
`onmessage` enables it; `addEventListener('message', ...)` alone does not.
Replacing the handler retains its listener position, and setting it to
null does not disable an enabled queue. Posted messages are serialized
with the native data-only writer at posting time. Each realm delivers at
most one message-channel task per cooperative turn, in eligible queue
sequence order, with task-source alternation so other timers or native
worker queues can run. Delivery requires no elapsed wall-clock time.
Explicitly closing a receiver discards its queue; closing a sender does
not revoke already accepted messages.

## Transfer and isolation

An endpoint has one native capability at a time. JS wrappers are
realm-local class instances; the native capability uses an opaque QuickJS
class with its owning context authenticated by the guest. No operation
accepts an endpoint index or caller-supplied realm ID as authority.
Transfer detaches the previous handle, preserves the endpoint's pending
queue, and creates a new wrapper in the receiving context. The prior
wrapper's handlers are not transferred. The new receiver's queue starts
disabled. The transferred port is available in the data graph (including
aliased references and cycles) and in the frozen `MessageEvent.ports`
array, in transfer-list order excluding ArrayBuffers.

Transfers work in `structuredClone`, `MessagePort.postMessage`,
dedicated worker postMessage in both directions, and sandboxed inline
frame postMessage in both directions. The transfer lists are validated
and data serialized before the native ownership change or buffer
detachment. Duplicate, closed/detached, unbranded ports and ports appearing
in data without a transfer-list entry fail with `DataCloneError`, as do attempts to transfer the sending
port or transfer an endpoint into itself or its own queued descendant.
An opaque frame remains opaque, has no external I/O or access to the
parent's JS objects, and uses the existing target-origin checks. A port
is only a data path, not a grant of network or host authority. The native
queue retains byte data and native endpoint capabilities; no function,
DOM object or cross-realm JS object alias is delivered. BroadcastChannel
and SharedWorker remain unsupported, as do ordinary external iframe
navigation and unrelated transferable types (such as OffscreenCanvas).

The native broker bounds individual queues at 128 messages and 16 MiB
(8 MiB in a child realm), the main realm at 1,024 messages and 64 MiB,
and each worker/frame at 256 messages and 8 MiB. Queue cost charges the
actual serialized bytes and native message overhead, including disabled
and in-flight queues; moving an endpoint moves its descendant
reservations to the receiving realm. The separate 8 MiB native writer
limit remains per message; at most 64 distinct transferable objects are
permitted in one transfer. Aggregate port queues remain at most 192 MiB
under the existing 16-child native realm ceiling; existing worker inbox
and outbox quotas remain independent. A finite 4,096-endpoint cap and 64
queued ownership nesting limit prevent unbounded native objects and
stack use. All quota failures leave source buffers and ports attached.

Native finalizers reclaim unreachable local endpoints; a weak
realm scheduler and local peer references allow abandoned local pairs
(including started pairs) to be collected. Ready receiving tasks keep
their wrapper alive until delivery/close, and started cross-realm or
in-flight recipients are retained conservatively until native
disconnection, explicit close/transfer or realm teardown. The native
capacity check attempts GC before rejecting new pairs. Realm retirement
closes its owned endpoints and releases native queue reservations.
This is bounded cooperative task and lifecycle support, not a full
HTML event-loop or garbage-collector conformance claim.

The focused tests cover previous local channel behavior, actual worker
and opaque frame round-trip transfer, JS data aliasing with transferred
ports, native realm authentication, queue migration, cold-process
restore before delivery, old-wrapper detachment, atomic mixed buffer and
port failure, ownership-cycle/depth rejection, reentrant getters,
termination and abandoned local pair reclamation. Cross-realm
communication retains the existing data-only structured-clone subset.

## Public OpenStreetMap verification

Reproduce using the expanded public-application gate:

```sh
sh bench/realworld/run-expanded.sh osm
```

The captured public OpenStreetMap page (2027-01-01 UTC) used a real
`MessageChannel` as MapLibre's asynchronous throttler. It no longer
failed during its original application script. All four original
captured application scripts completed; its actual Leaflet raster-layer
map and controls mounted and the public same-origin layers pane
returned a successful GET. The original Zoom In control was clicked
and the application's URL hash moved from zoom 3 to 4 with a new set
of 16 zoom-4 raster tile resource URLs. A full snapshot of 7,325,097
bytes restored in a distinct OS process (observed 562 ms), with the
same map and control DOM objects and exact saved state/URLs. A second
actual Zoom In advanced to zoom 5 and 12 new zoom-5 resource URLs,
preserving the map center. The strict feature gate returned
`FEATURE_PASS`. No app bundle or map state was substituted and no remote
editing or other mutation was attempted.

This proves real local map-control behavior and cold-resumption of
map state/tile selection; it does **not** prove that external raster
tiles were fetched and decoded into pixels, WebGL rendered, or every
OpenStreetMap feature worked. The separate analytics script was omitted
by the public test's safe origin restrictions.
