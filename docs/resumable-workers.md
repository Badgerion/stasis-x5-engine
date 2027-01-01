# Dedicated Worker resumption

Stasis' `Worker` is a cooperative dedicated-worker implementation backed by an additional **native QuickJS JSContext** in the same WASM guest runtime. Worker globals, lexical bindings, intrinsic prototypes, module graph, timers, listeners, private closures, and work queues all reside in the one snapshotable linear-memory heap. Worker code is not evaluated against the page global, and it cannot access the document or arbitrary registered host functions.

## Loading and scheduling

`new Worker(url, {type: 'classic' | 'module', name})` accepts a same-origin HTTP(S) or registered `stasis:` URL, relative to the current document base. The embedding's existing module source registry/resolver must supply script text; no implicit network access is introduced. Source is captured at construction (including an authorized local Blob worker URL if the Blob registry is installed), then user code starts on a later explicit `engine.tick()`. A missing source produces a constructor error, rather than an asynchronous download. Classic source uses its real native script filename; `importScripts(...urls)` resolves against the worker entry URL, and native module workers support static/dynamic imports, import.meta and asynchronous module initialization in their own realm. Module dependencies remain same-origin and subject to the ordinary host resolver's policy. Classic `importScripts` treats each reference as a URL, not a module import map; same-origin imports retain the ordinary source resolver. Relative imports from Blob URLs and other Blob dependencies are refused explicitly.

### Explicit external classic script imports

Classic dedicated workers can additionally execute **exact canonical HTTPS script URLs** authorized by a separate embedder callback. Default remains deny. This does not allow cross-origin worker entry scripts, cross-origin ESM imports, arbitrary host calls, Blob-relative imports, redirects, network fetch, or credentials. Merely registering an external script in the module registry or granting a fetch/CORS origin does not authorize its execution in a worker.

```js
import {createEngine,classicWorkerImportHostEntry} from 'stasis-x5-engine';
const doc='https://page.example/';
const url='https://cdn.example/pinned/editor.worker.js';
const host=classicWorkerImportHostEntry(doc,[url],address=>capturedScripts.get(address));
const engine=await createEngine({host});
```

The Rust equivalent is `classic_worker_import_host_entry(document_url, allowed_urls, resolver)` in `stasis_x5_engine::parse`; combine the returned host entry with any other independently authorized entries. The host binding is native-only, not registered on any JS global. The guest passes its authenticated immutable worker entry and validated script URL via a primitive-string-only serializer that cannot be altered by page Array.prototype.toJSON. The helper validates the owning origin, permits at most 128 exact URLs, rejects credentials, fragments, noncanonical addresses and non-HTTPS external sources. Both hosts bound returned source to 8 MiB. The embedder supplies approved script text; if it chooses to retrieve it, it must independently enforce anonymous, no-redirect transport and egress/private-address policy. The engine never fetches automatically.

Per worker, classic import attempts are capped at 256 and cumulative imported script bytes at 32 MiB. Per guest, attempts are capped at 2,048 and bytes at 64 MiB; the counters are part of the snapshot, including after worker termination. Denied source lookups consume an attempt. Source is obtained through the dedicated classic capability on each external import; there is no fallback to ordinary module registry or cached authorization. The script runs in the existing isolated worker context, without changing origin, location or network privileges. Module workers cannot invoke the classic capability.

On restore, the existing host table identity must match. The current host entry handles every subsequent external import, so a changed or revoked allowlist is respected even for a URL that was imported before freezing. Already-executed code and state remain in the snapshot, just as captured same-origin application code does; revoking a host grant does not retroactively erase trusted checkpoint contents.



The engine pumps main timers and, per tick, at most one logical task from each worker, alternating timers with inbound messages when both are available; at most one queued outbound event per worker is dispatched. Native promise jobs are drained at the outer guest evaluation checkpoint, with the existing runtime-wide execution and microtask budgets. This is **cooperative scheduling, not OS threads or parallel execution**. Exact browser ordering among unrelated task sources is not claimed. Long native operations and trusted synchronous resolver callbacks must still be bounded by the embedding host. Worker-local timeout/interval callbacks and clock values use the supplied host clock, and pending timers remain checkpointed.

Callback functions, `onmessage`, `onerror`, `onmessageerror`, `addEventListener`/remove, native closure state, pending inbound/outbound messages, and promise/timer work survive snapshots. Error notifications include message and entry filename, not full browser stack/source-location diagnostics. `close()` finishes the current worker task, discards pending inbound tasks, timers and future native jobs, while allowing already queued outgoing messages to be delivered. Main `terminate()` removes the worker and pending outgoing work as well. Realm-specific rejection tracking prevents page code from retrieving raw rejected worker promises. A fatal WASM trap still invalidates the entire engine as described in runtime-safety.md.

## Message data and ownership

Cross-realm delivery uses a bounded data graph encoder and QuickJS's native data-only object writer/reader in the destination realm; no callable objects, references to page objects, or executable bytecode cross. It preserves repeated references/cycles, primitive values (including BigInt and special numeric values), objects and array holes/extra enumerable string properties, Map/Set, Date, RegExp, basic Error objects, boxed primitives, ArrayBuffer, typed arrays and DataView. Buffer alias relationships among views are retained. Object getters are evaluated to obtain own enumerable values, and class instances are flattened to plain data as in standard structured cloning; DOM objects, functions, symbols, proxies, unsupported custom classes, and shared memory are rejected. MessagePort transfers use the native endpoint capabilities and realm-local wrappers described in [message-channels.md](message-channels.md); a port cannot be cloned without its transfer-list entry. Other browser-platform cloneable types such as Blob/File, ImageBitmap and OffscreenCanvas are not supported by this worker transport yet.

ArrayBuffer transfer lists are implemented, including `postMessage(data, [buffer])`, `postMessage(data, {transfer: [buffer]})` and `structuredClone(data, {transfer:[buffer]})`. The destination gets a copied independent buffer and the sender's buffer and views are detached **only after** a successful clone/queue insertion. This has correct detach/ownership semantics, not a zero-copy optimization. Duplicate, detached, shared or unsupported transferables fail with DataCloneError without detaching a valid source buffer. The guest has a bounded global queue (16 live worker realms, up to 128 incoming and 128 outgoing messages per realm, 8 MiB serialized per message, 64 MiB queued total, 16,000 graph nodes, 131,072 graph properties, 64 transfers per message, 4,096 timers per worker). Source scripts are capped at 8 MiB and bootstrap at 256 KiB.

## Worker platform surface

Worker context provides native ECMAScript, local self/location/navigator, UTF-8 TextEncoder/TextDecoder, monotonic performance.now, ordinary timer callbacks, event/message/error primitives and genuine host entropy backed by the same reserved crypto capability as the page. No DOM/window/localStorage or arbitrary user host functions are registered in a worker. Worker-local buffered Fetch and async XHR are available only through the explicit host opt-in and durable page/worker broker described in [network-bridge.md](network-bridge.md#dedicated-worker-networking-opt-in). Worker termination cancels or reconciles its outstanding leases. Sockets, nested/SharedWorker and BroadcastChannel explicitly reject; local and transferable MessageChannel ports are supported. Service workers, CacheStorage, streams, SubtleCrypto, transferable graphics and other browser APIs remain incomplete. No worker silently inherits arbitrary host or transport authority.

## Verification

`node --test test/worker-resume.test.mjs` exercises isolated globals and user-host capability denial, genuine module/classic loading, binary transfers and graph cycles, error/close/termination handling with cancellation of queued native jobs, real fresh OS process timer/queue continuation, and pool-tenant isolation. Rust `cargo test --release --locked -p stasis-x5-engine --test worker_resume` exercises pure Rust checkpoint restoration and an actual **Node → Rust → fresh Node** module-worker snapshot, including queued transferred buffers and captured timer callbacks across both hosts using the same WASM image. It also confirms that unauthorized worker URL imports and network calls do not reach the trusted host.

### Real pinned external Monaco worker

Two independent public-code gates use the exact Monaco 0.55.1 editor worker URL, without a broad CDN grant:

```sh
node bench/realworld/monaco-worker-import.mjs freeze
node bench/realworld/monaco-worker-import.mjs restore
node bench/realworld/monaco-editor.mjs freeze --external-worker
node bench/realworld/monaco-editor.mjs restore --external-worker
```

The first freezes a pending Blob-worker startup before any import. A distinct process restores its 1,265,432-byte snapshot, invokes only the explicitly authorized CDN script (251,818 bytes, SHA-256 `816b0b9a5aa5626cbd29b19cf74a792829badeb8292316b88b1046dc0ecf2b4c`), and receives the genuine deployed wrapper's `vscode-worker-ready` event. The second uses the unmodified upstream AMD editor in an explicit virtual page with a different origin from its CDN. It imported that exact worker once, rendered and edited Markdown, froze its 11,018,123-byte snapshot, restored the same editor/model/DOM objects and selection in 1,577 ms, and rendered a second actual keyboard edit. No second external source load, error logs or unhandled rejections were observed. These timings are test-run observations, not throughput guarantees. These gates do not by themselves claim full Dillinger application parity.

The cross-host Rust `classic_worker_import_resume` test exercises Node → Rust → fresh Node with a changed exact grant at each restore. Captured state persists but previously authorized script imports are denied on future calls unless the current host grants them.

The native guest artifact is reproducible with the shipped `guest/build.sh` and WASI SDK 35. Because the guest binary and bootstrap change, previously issued snapshots fail closed on guest-image fingerprint mismatch; no in-place snapshot migration is implied.

### Bounded queue-pressure relief

A normal cooperative host tick still advances one task and at most one
outgoing event per active worker. Native queue counts and byte/realm limits
are unchanged. When any worker/frame inbox or outbox reaches 32 queued
messages, the Node and Rust hosts may run up to eight additional worker
checkpoint calls around the normal tick. Each checkpoint is a separate
guest eval, including its native Promise microtask drain. This preserves
task ordering and avoids invoking worker callbacks reentrantly during a
`postMessage` clone/transfer transaction. The pressure pump distinguishes each owned child's inbox and outbox.
A pressured inbox consumes worker work before dispatching an outgoing
parent callback that might enqueue more messages; a pressured outbox
drains outgoing events before starting another producer task. If relief
made progress but the queue remains at least half full (64 entries), the
host returns a bounded pressure-only turn and defers ordinary producer
timers to its next tick. A no-progress turn may run normal tasks needed
for startup or network/timer readiness. It neither loops unboundedly
nor raises queue limits. The pressure value
is read through a trusted host WASM export; it is not exposed to page or
worker JavaScript. An individual over-quota synchronous producer burst
still fails normally.
