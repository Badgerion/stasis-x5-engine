# Snapshotable local message channels

Stasis implements `MessageChannel` and its entangled `MessagePort` pair
inside each individual main, dedicated Worker or sandboxed inline-frame
realm. The pair, task ordering, started/closed state, structured-cloned
payloads and handlers are genuine objects/queues in guest linear memory,
not a host event loop or an external message broker. The same guest heap
can resume in another process without replaying either endpoint.

The receiving queue initially is disabled. `start()` or assigning
`onmessage` enables it; `addEventListener('message', ...)` alone does not.
Replacing the handler retains its listener position, and setting it to
null does not disable an enabled queue. Each accepted message is copied
with the existing graph structured-clone/native serialization boundary
at posting time, then decoded and delivered as a `MessageEvent` in a
subsequent cooperative task checkpoint. The channel scheduler delivers
at most one message per realm per turn, maintains the order of eligible
unshipped tasks, and alternates with the realm's other task sources.
This does not implement the entirety of HTML's event loop or all DOM
EventTarget semantics. Port delivery needs no elapsed wall clock time.
An explicitly closed receiver discards its queue; closing a sender
does not revoke already posted messages.

The local channel implementation supports the existing data clone
subset (including cyclic/aliased graphs and ArrayBuffer transfer).
`MessageChannel` and `MessagePort` objects are never silently cloned
as ordinary records. **Transfer of a MessagePort, including within
one realm, is explicitly unsupported**: every such transfer list or
data clone fails with `DataCloneError`, atomically without detaching
other buffers. Transferring a port's ownership between native worker,
frame or main realms will require a distinct secure routing protocol,
not passing a guest object reference across contexts. Local channels
grant no new network or host authority. BroadcastChannel and
SharedWorker remain unsupported.

To bound queue resources, every pending graph (even on disabled ports)
reserves count and a conservative graph-memory estimate before native
copy or ArrayBuffer detachment. In the main realm the aggregate limit is
1,024 messages and 64 MiB; an individual port may hold at most 128
messages and 16 MiB. Each isolated worker/frame realm has a 256-message
and 8 MiB aggregate limit, so the existing 16-child native realm ceiling
also bounds their total reservations (at most 192 MiB including main).
The existing native structured-clone byte cap remains 8 MiB per message.
Quota failure leaves transfer buffers attached. Delivery, explicit
receiver close and finalization of unreachable ports release charges.
GC and finalization are not guaranteed to be prompt, so reservations
may remain conservative until cleanup executes; explicit close is
deterministic. These are message queue limits, not an overall guest
heap limit.

The semantics follow the relevant subset of the
[HTML Standard message channel algorithm](https://html.spec.whatwg.org/multipage/web-messaging.html#message-ports).
The focused JS tests cover event identity, explicit/ascribed start,
queued FIFO delivery, handler replacement, microtasks, reverse
messaging, close behavior, non-aliasing data, atomic transfer/quota
failure, unstarted aggregate queue accounting, timer/worker fairness,
cold-process restore with a different clock, pooled tenant isolation,
and independent worker/frame channel delivery and rejected port transfer.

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
