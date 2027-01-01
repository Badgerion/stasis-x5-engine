# Bounded byte streams and gzip

The shared main/worker network bootstrap includes a guest-resident binary
ReadableStream subset, a buffered DecompressionStream('gzip'), Response
consumption of byte streams, and Blob.stream(). Queued bytes, pending
reads/writes, producer closures, and promise continuations live in the
snapshotable heap. No decompression server, socket, host zlib callback,
or new runtime dependency is needed.

RFC 1951 stored/fixed/dynamic blocks and RFC 1952 gzip members are decoded
with bounded canonical Huffman tables and a growing byte buffer. A gzip
member's CRC32 and ISIZE are checked; invalid/truncated input fails rather
than yielding partial content. Concatenated members and optional gzip
header fields are supported. Compressed input, retained stream bytes and
decompressed output each have a 32 MiB bound; stream queues also have
a 4096-chunk bound. Existing HTTP request/response limits and the
trusted NetworkPolicy remain independent and unchanged.

The stream implementation handles byte chunks with queued reads,
pull/start/cancel, locks, pipeThrough to the bounded transform, and
streaming-body consumption. Decompression buffers input until close; it is
not an unbounded incremental decompressor or a complete WHATWG streams
implementation. BYOB, arbitrary object streams, tee/cloning streamed
responses, backpressure strategies, generic transform streams, and zlib
or raw DEFLATE formats are not implemented.

Tests decode exact bytes using stored/fixed/dynamic/concatenated members,
assert corrupt and oversized archives fail, preserve a half-fed gzip
stream across a cold runtime restore, and complete an actual worker's
leased, CORS-authorized binary fetch after restore before decompressing
inside the worker. Main and worker install the same code.

The opt-in deployed Svelte playground compiler test grants anonymous GET
access to only the public version-resolution and package-tarball paths
needed by that playground (data.jsdelivr.com, registry.npmjs.org,
pkg.svelte.dev). Real response CORS headers are respected, no credentials
or external mutations are used, and the cached responses are not committed.
The live bundler subsequently uses [nested WebAssembly](nested-webassembly.md)
to execute the actual parser. The separate compiled-preview gate verifies
the real site's mounted output, cold resumption, and subsequent
editor-triggered recompilation.
