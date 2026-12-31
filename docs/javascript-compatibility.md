# Real JavaScript compatibility in the native Rust host

The native QuickJS guest now supports real ECMAScript module graphs and an asynchronous guest/host network boundary. Both the Rust host and the current Node/WASM package use this same guest; the old Emscripten reference host remains separate. The goal is to preserve actual language/runtime state, not rebuild it by replaying application scripts.

## Modules

Register a resolver that serves approved, normalized absolute module URLs, or preload an explicit source registry in the guest. Use the URL-aware document loader so relative imports, import maps and `import.meta.url` use the actual document URL.

```rust
use std::sync::Arc;
use stasis_x5_engine::*;
use stasis_x5_engine::parse::{
    load_and_run_js_with_url, module_resolver_host_entry, parse_html_transfer,
};

let host = host_table(vec![module_resolver_host_entry(Arc::new(|url| {
    match url {
        "https://app.example/app.js" => Some(
            "import {answer} from './shared.js'; globalThis.answer=answer;".into(),
        ),
        "https://app.example/shared.js" => Some("export const answer=42;".into()),
        _ => None,
    }
))]);
let mut tab = create_engine(host.clone(), system_clock())?;
let tree = parse_html_transfer(
    "<script type=module src=/app.js></script>", true,
);
tab.eval(&load_and_run_js_with_url(&tree, None, "https://app.example/"))?;
assert_eq!(tab.eval("answer")?, serde_json::json!(42));
let snapshot = tab.snapshot_full();
let mut revived = restore_engine(&[&snapshot], None, host, system_clock())?;
assert_eq!(revived.eval("answer")?, serde_json::json!(42));
# Ok::<(), StasisSnapshotError>(())
```

The resolver is deliberately not a general URL fetch function. A browser shell must apply its authorization, CORS/integrity, size, redirect, DNS and cache policies when fetching module resources. Native QuickJS handles ESM bindings, identity, module-scope execution, graph evaluation and jobs, including dynamic import, scoped import maps, `import.meta.url`/`resolve`, top-level await, and JSON default exports with `with {type: "json"}`. JSON and ordinary JavaScript have distinct module cache keys; unsupported attributes are rejected. The resolver runs synchronously when QuickJS needs source; prefetch/cache remote resources in the shell, rather than claiming a native module loader can await arbitrary host I/O. HTML parser-time execution and full browser script scheduling are not simulated: the transferred DOM is fully built first, and script order is deterministic. This is not complete HTML/browser conformance.

## Asynchronous network bridge

See [network bridge contract](network-bridge.md) for the transport, lease and response policy in detail.

The guest has promise-based `fetch`, `Request`, `Response`, `Headers`, abort signals, and asynchronous `XMLHttpRequest`. It constructs request descriptors; Rust enforces a trusted, explicit `NetworkPolicy` before returning them to the host. The engine owns no HTTP socket. The embedding application supplies the actual transport and keeps credentials/cookies under its own policy.

```rust
use stasis_x5_engine::*;

let policy = NetworkPolicy::new("https://example.com/app/", "durable-tab-42")?;
let host = host_table(vec![]);
let mut tab = create_engine(host.clone(), system_clock())?;
tab.configure_network(&policy)?;
tab.eval("fetch('/items').then(r => r.json()).then(v => globalThis.items=v)")?;

let batch = tab.drain_network(&policy)?;
let request = &batch.requests[0];

// IMPORTANT: persist the now-leased checkpoint and a durable operation
// ledger before actually dispatching HTTP. The following is a fixture.
let checkpoint = tab.snapshot_full();
let mut revived = restore_engine(&[&checkpoint], None, host, system_clock())?;
assert!(revived.drain_network(&policy)?.requests.is_empty());

let response = NetworkResponse {
    status: 200, status_text: "OK".into(),
    headers: vec![("content-type".into(), "application/json".into())],
    body: br#"{"items":[1,2,3]}"#.to_vec(),
    url: request.url.clone(), redirected: false,
};
revived.complete_network(&policy, request.sequence, Ok(response))?;
assert_eq!(revived.eval("items")?, serde_json::json!({"items":[1,2,3]}));
# Ok::<(), StasisSnapshotError>(())
```

Typically the browser shell will:
1. Configure the authoritative URL and a unique, durable tab scope. Default to same-origin read-only requests; grant mutations narrowly when an application needs them.
2. Evaluate JS, drain authorized request descriptors, persist the lease checkpoint and a durable operation ledger atomically. The operation ID must be associated with the descriptor digest so restoring an earlier checkpoint does not permit a duplicate or divergent dispatch.
3. Execute HTTP outside the guest; obey the policy on every redirect, bound body size/time, keep DNS/SSRF and credential rules in the transport, and respect cancellations.
4. Deliver the response or a named error using the same trusted policy and sequence. QuickJS promise jobs resolve in the restored guest. Persist the resulting checkpoint. A leased request is not automatically reissued after restore; duplicate, stale or aborted completions are ignored.

A cross-origin response is not unrestricted just because a page called `fetch`. The shell must opt in to exact CORS origins; complex preflight-required or cross-origin credentialed calls are intentionally refused for now. Response bodies are buffered and bounded, not streamed. Read and mutation requests can be interrupted; the host reconciles external effects or delivers an explicit failure. The same-origin policy does not replace secure DNS resolution and a private-address policy in the transport.

## Node / Vercel package

The new Node/WebAssembly host registers the same module source resolver name
and bootstraps the same guest. Import the network policy and module resolver
from the package:

```js
import {createEngine, restoreEngine, NetworkPolicy, moduleResolverHostEntry} from 'stasis-x5-engine';

const host = moduleResolverHostEntry(url => url === 'https://example.com/app.js'
  ? "export const answer = 42; globalThis.answer = answer;" : null);
const policy = new NetworkPolicy('https://example.com/', 'tab-42');
const engine = await createEngine({host});
engine.configureNetwork(policy);
engine.eval("import('https://example.com/app.js')");
engine.eval("fetch('/items').then(r => r.json()).then(v => globalThis.items=v)");
const batch = engine.drainNetwork(policy);
const checkpoint = engine.snapshot();
engine.dispose();

// Transport owns the HTTP operation and durable ledger; fixture response here.
const revived = await restoreEngine(checkpoint, {host});
revived.completeNetwork(policy, batch.requests[0].sequence, {
  status: 200, statusText: 'OK', headers: [['content-type','application/json']],
  body: Buffer.from('{"items":[1,2,3]}'), url: batch.requests[0].url,
  redirected: false
});
```

Node and Rust use the identical ABI stamp `guest-wasm-quickjs-2`,
host table metadata, and exact guest binary/bootstrap fingerprint. The
cross-host integration regression actually transfers a native module, its
closure, and a pending asynchronous request Node → Rust → Node.

## Snapshot compatibility

Native ABI v2 snapshots pin the exact guest WebAssembly image and bootstrap. Older native heap images and a same-ABI image built with a different guest binary/bootstrap fail closed; the container format is still decodable for inspection. This is not a migration of old live heaps. Larger heaps rebase to a full snapshot when the base length changes, and expanded instances are not reused as smaller pooled instances. Snapshot checksums and build identity are not encryption or authentication; secure storage and per-tab authorization are still the embedder's responsibility.

## Verify

Install the locked npm dependencies (the existing Rust integration tests use the installed Preact bundle), install a Rust toolchain, and rebuild the guest if changing `guest/shim.c`:

```sh
npm ci
# Bundle in this change rebuilt with wasi-sdk 35.0.
WASI_SDK=/path/to/wasi-sdk sh guest/build.sh
cargo test --release --locked
npm test
```

The native regression suites test import graphs, live bindings, cyclic and dynamic imports, JSON import attributes, pending top-level await, network completion after restore, request leases and policy, snapshot build mismatch and memory growth. The compatibility workflow regression uses the actual Preact ESM distribution with an import map and an asynchronous guest request. It snapshots with an outstanding request, restores in a fresh process, clicks a real rendered button, snapshots before the mutation response and completes it after another restore. This is a controlled local fixture, not browser-wide parity or a live website benchmark.

One measured run of the integrated fixture (x86-64 Linux, Rust release build) produced a 339,817-byte shared base, a 177,014-byte catalog pending-request page diff (38.6 ms freeze; 110.9 ms new-process restore), and a 183,014-byte mutation pending-request page diff (25.1 ms freeze; 17.7 ms second restore in the parent process). These are single-run timings, not medians or a general real-world benchmark. The earlier pre-rebase checkout passed 78 native Rust tests and 39 reference JavaScript tests. The subsequent Node/WASM convergence adds an actual cross-host transfer regression and packaged-host tests.

## Still open

Full browser compatibility is much larger: WebSocket, EventSource, service workers, streaming request/response bodies, IndexedDB parity, preflight and a production HTTP transport, parser-time script scheduling, native subresource loading and full module MIME/integrity enforcement, browser-exact layout/observer delivery, and execution limits/production secure snapshot storage. This patch establishes the engine primitive and the host contract needed to build those next.
