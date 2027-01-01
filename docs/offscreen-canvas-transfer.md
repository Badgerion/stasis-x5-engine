# Bounded transferable OffscreenCanvas (software 2D checkpoint)

The engine's browser canvas surface can be handed to an actual dedicated
worker. The Worker has its own realm-local genuine software Canvas2D
implementation; the pixels, paths, state, and queued jobs are in the
snapshot-owned guest. Default WebGL and WebGL2 remain **unavailable**.

The HTML canvas's transfer method creates an OffscreenCanvas and a real
placeholder. An OffscreenCanvas with no rendering context can be
transferred using the normal structured-clone transfer list; attempting
to transfer a canvas with an existing context fails. The sender becomes
detached (dimensions zero; context access, resize, and bitmap-source
operations throw). A repeated reference in the data graph remains the
same receiving canvas. Rejected message admission, invalid graph, or
reentrant canvas state change before native admission does not detach a
valid sender. No host GPU object or pointer from another realm is shared.

This follows the contextless transfer requirement and asynchronous
placeholder model of the [HTML Standard](https://html.spec.whatwg.org/multipage/canvas.html#the-offscreencanvas-interface).
For a linked canvas, the data-only clone graph transfers a genuine
native MessagePort ownership capability together with the dimensions.
Internal presentation endpoints are not exposed in public message
events. The existing native queue/port code authenticates ownership,
admission and in-flight endpoint state. The structured-clone codec
holds the canvas hooks, not the page. Acknowledgements and captured
port intrinsics prevent unrestricted presentation queues and accidental
prototype-hook interception.

The owner renders pixels into its actual Canvas2D bitmap and publishes a
copied RGBA frame at a microtask boundary; the linked HTML placeholder
stores the real frame from the worker and acknowledges receipt. Only
one presentation is in flight per linked canvas. Further raster
mutations coalesce until the acknowledgement. Native message-queue
quotas still apply. On a fatal presentation-queue refusal, the publisher
closes the channel and reports the failure rather than claiming a
successful frame. Linked surfaces are limited to 1.5 Mi pixels (6 MiB
RGBA) and 4,096 pixels per side; ordinary detached/standalone surfaces
retain the existing Canvas2D size cap.

An application can read the placeholder as a genuine CanvasImageSource
using drawImage/createPattern or export its actual PNG. It cannot
obtain another rendering context or transfer the original HTML canvas
a second time. Worker resize changes the actual presentation dimensions
and bitmap-source size without forging a change to HTML content
attributes. Updating the CSS/native layout intrinsic size to match
worker natural size is still open. The presentation scheduling is
snapshotable task/microtask coalescing, not a complete browser paint
event loop. Contextless linked resize is presented when a real context
is initialized. Worker Blob/image bitmap export, complete font/image
support, GPU/GL contexts, and system/display compositing remain
separate capabilities.

The regression uses a real dedicated worker, not application/vendor
source substitution. It freezes with the actual transferred canvas
still in-flight, restores in a fresh OS process, draws actual red
pixels on the worker-owned surface and checks them by drawing the
HTML placeholder onto an independent Canvas2D readback surface. The
worker's original context remains live and identical through a
further snapshot/restore, paints blue, and then resizes and paints
green; the transparent old pixels and new larger bitmap are verified.
Negative tests cover missing transfer, active context, detached
owner, graph repeated references, invalid serialization, reentrant
context initialization, context-property tampering and queue quota
rejection without detachment.

Run:

```sh
node --test test/offscreen-transfer-resume.test.mjs
```

This checkpoint closes the basic ownership/2D placeholder transport
gate. It does not claim modern deployed Pixi gameplay or advertise
unsupported WebGL2. Actual Pixi's shaders, textures and graphics
pipeline require further work.

The dedicated worker's real `requestAnimationFrame` now schedules a bounded
callback at the next cooperative host-clock frame boundary and supplies a
worker-relative monotonic timestamp. No physical display/vsync is claimed.
A queued callback and its cancellation remain native guest state across
cold restoration; the focused test proves no early callback, cancelled
callback omitted, and successive genuine 17ms/34ms timestamps. This is
ordinary dedicated-worker functionality, independent of experimental GL.
