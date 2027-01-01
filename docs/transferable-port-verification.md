# Transferable MessagePort verification

This gate tests actual deployed [MDN channel messaging
demo](https://mdn.github.io/dom-examples/channel-messaging-multimessage/).
The host fetches the original parent and child HTML and stylesheet over
HTTPS, preserves both JavaScript programs, and maps the child's
`iframe src="page2.html"` into an opaque `sandbox="allow-scripts"`
`srcdoc` instance. This mapping is explicit: Stasis still does not claim
general iframe URL navigation or same-origin iframe DOM access. Cross-origin
fonts are not requested. The parent app's load listener transfers the actual
channel's second port, and the child receives it through `MessageEvent.ports`.
Both endpoints remain guest-native capabilities, not host handles.

```sh
node bench/realworld/mdn-message-channel.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/mdn-message-channel.mjs restore
```

The gate requires the real parent form's button click to enqueue the first
message, the actual iframe script to append a list item and respond via the
transferred port, and the original parent callback to render its reply.
A second click queues a message without ticking. The fresh-process restore
requires unchanged visible state and identity of the original button and
iframe list; then checks delivery of the pending message and a new button
interaction. Captured resource hashes must match. No app callbacks or
port messages are substituted.

The independent Rust integration test
`transferred_worker_endpoint_and_queued_port_data_cross_node_rust_node`
also freezes a queued port and transferred byte array before starting its
dedicated worker. Rust restores, verifies realm-local port identity and
actual bidirectional message delivery, queues further data, then freezes
again. A fresh Node host restores, delivers queued data and sends a new
message. The original parent port identity and worker counter survive.
