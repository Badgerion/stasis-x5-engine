# Guest-local BroadcastChannel

The active page realm provides BroadcastChannel for same-name subscriptions
created under the same tuple document origin. No host registry, external
network/mutation capability, inter-instance channel, or cross-frame/worker
transport is added. Each post validates and clones the payload, snapshots the
current membership (excluding its sender), and delivers a distinct clone to
each still-open receiver on a subsequent cooperative tick. A receiver added
after the post does not receive the earlier message. Closing a channel clears
the membership and pending delivery to that receiver; posting after closure
throws InvalidStateError. Message ports, channel objects and functions are
not cloneable; the existing native structured-clone codec bounds graphs and
individual messages (8 MiB). The guest retains at most eight pending posts
and 128 open channel memberships; excessive names, counts and pending posts
are rejected. Weak membership permits inactive unreachable channels to be
collected, while active listener subscriptions remain rooted. Pending messages,
listeners, channel identity and cloned payloads survive cold restoration.

This supports independent components synchronizing preferences in one
resumable page. It deliberately is not the browser-wide same-origin bus:
separate Stasis instances and isolated child realms cannot communicate through
this API. Embedders must design explicit profile/storage-key routing and
authorization before enabling cross-document BroadcastChannel semantics.
