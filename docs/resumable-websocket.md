# Resumable WebSocket operation/event leases

Figma's real prototype application progressed beyond its earlier modern JavaScript capability check and surfaced the next generic API absence: `WebSocket` in the main page. This increment provides a genuine main-realm guest WebSocket interface with an **explicit, host-owned transport contract** in both packaged Node and Rust hosts, not an automatically connected browser or a Figma-specific shim.

The interface implements the supported portions of the [WHATWG WebSocket API](https://websockets.spec.whatwg.org/): `CONNECTING/OPEN/CLOSING/CLOSED`, URL/subprotocol validation, `protocol`, `extensions`, `binaryType` (`blob` and `arraybuffer`), string/ArrayBuffer/typed-view/Blob sends, `bufferedAmount`, close code/reason validation, `CloseEvent`, event listeners and handler attributes. The immutable guest Blob implementation completes serialization in native promise order; later sends cannot overtake an unfinished Blob serialization. Send payload bytes are copied before admission, so mutable typed views cannot change an already queued message.

The host does not fabricate an open event. A socket created before configuration fails asynchronously with `error` then `close(1006)`. Workers and isolated frames retain their existing explicit denied WebSocket behavior; there is no main-realm authority alias in them. Real worker/frame WebSocket support requires separate owner-aware routing. The host-session supervisor's new transport methods are not implemented in this increment. URL parsing inherits the guest's currently bounded URL implementation; queue exhaustion uses an explicit `QuotaExceededError` rather than an unbounded browser transport buffer. General event dispatcher listener limitations remain. This is scoped compatibility, not complete WPT/Chromium WebSocket parity or proof of Figma editing.

## Trusted transport usage

```js
import {createEngine, WebSocketPolicy} from 'stasis-x5-engine';
const e = await createEngine({pool:false});
const p = new WebSocketPolicy('https://example.test/app','unique-tab-id')
    .allowURL('wss://example.test/echo');
e.configureWebSocket(p); // before loading/running page scripts
// Actual app: let ws = new WebSocket('wss://example.test/echo', 'chat')
const ops = e.drainWebSocket(p); // no I/O; marks operations leased
// Only a trusted host transport may dispatch authorised ops in queue order.
// Persist updated guest checkpoint and operation ledger before external I/O.
// On actual peer handshake, deliver the transport outcome:
e.deliverWebSocket(p, ops[0].socketId, {
  sequence:1,type:'open',protocol:'chat',extensions:''
});
// Acknowledge accepted send/close operations with the numeric op.id, not
// their prefixed operationId. An acknowledgement means host transport
// acceptance, not proof of peer receipt.
// For live messages use monotonic per-socket sequence numbers:
e.deliverWebSocket(p, ops[0].socketId, {
  sequence:2,type:'message',encoding:'text',payload:'actual peer message'
});
```

The code is an illustrative transport contract, not a live example.test invocation. `WebSocketPolicy` exact-allowlists canonical credential-free `ws:`/`wss:` URLs, rejects non-WebSocket schemes and mixed HTTPS→WS, binds document and durable unique tab scope, and revalidates all leased operations and incoming events. If a NetworkPolicy was configured, it must name the same document and scope. The exact sorted URL allowlist/document/scope fingerprint is stored in the guest snapshot and revalidated on every host drain, ack and event. A changed/broadened/revoked policy fails rather than silently granting additional authority. Same-document/scope revoked inspection exposes opaque IDs only so an operator can explicitly interrupt those connections. Configure a different policy only after all old sockets are terminated. Host must keep actual approved remote egress, DNS/address checking, endpoint origin/handshake policy and session credentials outside guest memory; the library supplies no automatic WebSocket client, cookie jar, proxy, redirect handling, CSP bypass or authentication. The real local fixture uses no credentials and an exact loopback URL only. A host must terminate or interrupt sockets on document replacement/session disposal; snapshots are not bearer authentication.

Typed bytes are conveyed as canonical base64, text as well-formed strings. Each message is limited to 1 MiB, aggregate unacknowledged outgoing bytes to 4 MiB, 64 sends/8 active sockets, and drain batches to 16 operations. Subprotocols have bounded count/length and valid HTTP token characters, close reasons at most 123 UTF-8 bytes. Base64 padding/decoded size, socket state, sequence, exact operation and scope are revalidated in the trusted host. The guest socket registry, on-event closures, immutable outgoing payloads and lease state are in linear memory; the actual TCP connection and remote server state are not.

### Crash and cold restoration

`drainWebSocket()` claims operations with durable `connectionId` and `operationId` values. A restored leased operation is **not** returned by another drain. The embedder must atomically persist its full lease/checkpoint and durable operation ledger before sending to an actual transport. Reconcile existing transport handles by their durable IDs; do not blindly resend leased bytes. Buffered incoming events held by the actual host can be delivered in strict increasing sequence after restore. Duplicate/old event sequence numbers return false; gaps are errors. Acknowledgements remove only previously leased send/close operations. This prevents duplicate guest delivery and automatic lease replay; remote application exactly-once effects still require a cooperating ledger/protocol, and a socket open in a dead host process cannot be resumed magically.

An independent restore without the real host transport must explicitly `interruptWebSocket(p,socketId)` rather than manufacture an open connection or replay pending bytes. It reports a real local terminal `error` and `close(1006, wasClean=false)` to the guest. The host must also clean up any live handle it controls when an app or host ends the socket. The Rust `configure_websocket`, `drain_websocket`, `pending_websocket`, `acknowledge_websocket`, `deliver_websocket`, `interrupt_websocket` methods use the same JSON contract and fingerprint. No new native dependencies or QuickJS source edits.

## Exact local conformance fixture

```sh
node --test test/websocket-resume.test.mjs
# Local-only provider fixture, Python websockets==16.0, Node 22+ WebSocket:
node bench/realworld/websocket-loopback.mjs
cargo test --release --locked -p stasis-x5-engine --test websocket_resume
```

Provider implementations are reused rather than rebuilding RFC6455: [Node's maintained browser-compatible WebSocket](https://nodejs.org/api/globals.html) and [Undici's explicit handshake headers/protocol options](https://github.com/nodejs/undici/blob/main/docs/docs/api/WebSocket.md) supply the real client, and [Python websockets 16.0](https://websockets.readthedocs.io/en/stable/) supplies the server. The server binds only `127.0.0.1`, requires the matching `Origin` and exact offered `stasis.test` protocol, and enforces 1 MiB incoming messages. The test's parent process owns the real connection. A separate child Stasis process contains only the guest; it sends a real text message, then freezes with the actual provider response waiting in the host and the send operation still leased. A completely fresh child loads the snapshot; exact JS socket identity survives, no operation replay occurs, and actual server response triggers the next typed-array send and then Blob send. The app closes through the real socket with code 1000/reason `done`. The provider observes one connection and exactly three messages. A separate cold branch without transport is interrupted with code 1006, without contacting the provider or replaying its leased operation. This is the claimed scope of the real application-independent gate; the actual deployed Figma canvas/edit gate remains open.

Exact source checkpoint `65a2abdfa12a152bbd408482d81b3d297dbe2b00` on prior released guest (base `3010505`, before the upstream QuickJS merge): Node 24.24.0, 5/5 WebSocket-focused tests passed; 15/15 existing network, worker-network, iframe and Blob regression tests passed on an unchanged tree. Local RFC6455 result `ACTUAL_WEBSOCKET_LOOPBACK_COLD_CONTINUATION_PASS`: guest process IDs 39 → 47, separate lost-transport branch 55, 1,783,860-byte snapshot SHA256 `09404b27949deff7a7322e4867fd024d821fdfa5452e3f2c73916d3f97887c29`, exact host-origin check, one connection, three actual echoed messages, no replay of the leased operation, explicit lost-transport close. These are real socket bytes, not a simulated peer or app-module fixture. Rust source and tests parse/format with the pinned toolchain; full Rust compilation/targeted execution remains pending while the preceding stage's release build uses the shared Cargo target. Reverify Rust and Node against the exact combined release before merging runtime changes.

## Exact stage-two integration and actual Figma progression

Integrated the stage-one GitHub branch at `26ab01f2472366d75923959f5dc7f36139c32628` (guest WASM SHA256 `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`, with upstream JS features, large-source transport and WebIDL work) plus the WebSocket source/evidence above in exact local stage-two source commit `0e2348c5d6b3184c5b3d0ee6586b8204fbd0eee7`. WebSocket changes did not rebuild or alter the stage-one binary. All stage-one test script entries were preserved and the WebSocket suite appended.

- Combined Node WebSocket suite: 5/5 tests passed.
- Actual RFC6455 fixture: `ACTUAL_WEBSOCKET_LOOPBACK_COLD_CONTINUATION_PASS`, guest process IDs 48 → 56, absent-transport branch 64; 1,860,310-byte snapshot SHA256 `8f54e590621e119cbb13547ba55a253f07d766992dac050ff1e8b13688ccd255`, exactly one real connection and three real provider messages, matching Origin, retained leased operation, no replay. No remote network traffic.
- Explicit cross-host Node-to-Rust-to-Node WebSocket policy/lease/identity test added in the integration branch. It is a transport-contract test, separate from the real loopback transport. Rust targeted execution awaits release of the preceding shared Cargo build lock.

The original [public Figma Embed Kit prototype](https://www.figma.com/proto/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples?node-id=5-3) was replayed from the existing exact hash-checked anonymous static capture; no site changes, credentials or new external resource fetches. To reproduce the socket diagnostic mode (capture only the permitted public static resources first):

```sh
python3 bench/realworld/figma-prototype-prepare.py
STASIS_FIGMA_WS_DIAGNOSTIC=1 timeout 240s node bench/realworld/figma-prototype-boot.mjs
```

The diagnostic configures the trusted `WebSocketPolicy` with an empty exact URL allowlist. Each real guest WebSocket attempt is classified using only protocol, known public parent domain, static route shape, query-parameter count and offered protocol count (no query values, document/session identifiers, auth data or complete attempted URL). Every operation is denied with no actual transport. Every guest HTTP request remains denied, and missing static assets remain unprovided. All captured content/reports are local ignored files. Final and incremental reports distinguish actual script completion from a timeout; no fake socket open or data delivery is used.

On exact stage-two, the original browser gate passed (`supported:true`, 334 initial nodes). Native document/stylesheet transfer took 4.685s. The original previously failing inline script **index 6** returned OK. It genuinely constructed two `wss:` sockets for Figmas' public parent domain with redacted route shapes `/api/[segment]` (13 query parameters) and `/api/multiplayer/[segment]` (7 query parameters), zero offered subprotocols, both observed CONNECTING. No attempt was sent. The real 17,954,900-byte classic script index 35 completed successfully in 166.106s under concurrent release-test/toolchain load, rather than the prior field-name rejection. All **49** original executable scripts returned a result, of which **48** returned OK; next observed script error was index 43 (`not a function`). The final real original page had 335 nodes, readyState complete, 0 canvases, no unhandled rejection records and 236,781,568 bytes of guest linear memory (not RSS). The app logged denial of one missing static module and its `compiled_wasm.wasm` fetch/compileStreaming attempt. No guest request was transmitted. The underlying runtime cause of script 43 is not isolated; the host's intentionally denied compiled Wasm/resource dependencies are separate blockers. This is a real application startup improvement, not a rendered Figma design or interactive/cold app pass.

### Exact stage-two Node/Rust verification

On local integrated stage-two source 25bdb0a4dfb165171347f5cf776d2c6e057b742d, the locked offline release Rust tests `websocket_resume` (3/3) and `compat_interop` (4/4) passed, including Node → Rust → Node transfer with outstanding socket leases, policy continuity, interruption and revocation. The 5/5 focused Node tests and real loopback client fixture passed on the same WebSocket source; the snapshot was 1,860,310 bytes and a single actual physical connection survived the guest's replacement, with three actual messages and no replays. These are host transport/guest-state gates, not external application authentication or worker/frame parity.
