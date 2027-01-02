# Explicit immutable large binary network responses

Normal network response validation retains the existing 4 MiB cap. Direct-engine embedders can opt in before executing document scripts to **one or two exact immutable HTTPS resource URLs** with a known decoded length >4 MiB and ≤32 MiB, plus SHA-256 digest. Aggregate admission is at most 64 MiB, once per resource in a durable document scope (consumption and cold restoration do not restore that allowance). The policy fingerprint binds the exact sorted URL/length/digest manifest to the document URL and scope across both Node and Rust. An admitted guest cannot switch or reset its durable document scope or large manifest; use a new engine for a different admitted document. An exact raw resource does not implicitly authorize other resources at its origin. Main realm only, GET only, no body, no credentials or preflight-required headers, no redirects. Standard CORS response validation still applies, including actual ACAO; cookies are filtered. Regular completion cannot be used to substitute smaller or unbound bytes for a configured immutable large resource.

Node:

```js
const p = new NetworkPolicy(documentUrl, durableScope)
  .allowLargeBinaryResource(exactStaticUrl, decodedLength, sha256);
engine.configureNetwork(p);
// Guest starts a real fetch(exactStaticUrl).
const req = engine.drainNetwork(p).requests[0];
// Trusted host uses the existing durable lease/operation ledger and a bounded
// transport or an already authorized exact capture; never replay remote I/O.
engine.completeLargeBinaryNetwork(p, req.sequence, {
  status:200, statusText:'OK', headers:actualValidatedHeaders,
  url:req.url, redirected:false, body:actualDecodedBytes
});
```

Rust has the corresponding `allow_large_binary_resource` and `complete_large_binary_network` methods, using existing `NetworkResponse`. Direct-engine APIs only; the host-session supervisor's IPC transport is intentionally not claimed by this increment. It still requires the host to enforce durable operation dispatch/reconciliation, DNS/vetted egress, socket/response timing, and resource capture bounds outside guest state. No automatic network or credentials are supplied.

The host hashes actual typed bytes against its trusted policy, validates response/header and exact URL/scope/lease, transfers compact JSON metadata separately and copies the byte buffer into a bounded guest linear-memory malloc region. A narrow host-only WASM export constructs a real QuickJS ArrayBuffer **adopting** that allocation with native guest free ownership; it calls the ordinary pending promise broker and runs the real bounded job checkpoint. The response uses a typed full-buffer view, and existing Response.arrayBuffer, text and clone semantics apply. There is no JavaScript integer-array serialization or fake response, no pointer or transport handle in page JS, no live external connection in snapshots. The actual guest allocation and runtime memory limit remain enforced; normal page-initiated clones/streams may allocate their own copies. On trap the instance is discarded, never frozen. Abort/stale/already completed leases cannot replay; same resource requested again in an admitted scope is explicitly rejected.

This bounded direct binary path does not imply arbitrary streaming-response parity, worker/frame raw binary routing, broad untrusted host network access, or renderer execution. Wasm compileStreaming still consumes the actual Response and follows the installed Wasm execution/admission profile.

Verified isolated Node tests exercise >4MiB exact bytes, real fetch Response, bodyUsed/clone, byte survival in a fresh OS process, duplicate/stale/one-resource reissue rejection, scope reset prevention, hash mismatch, CORS mismatch, spoofed URL and default cap behavior. Rust native and Node→Rust→Node interchange regressions are included and must pass on the exact combined release.

## Actual 30.4 MB renderer capture transfer

The independent bounded diagnostic `node bench/realworld/figma-renderer-raw-body.mjs` uses only the exact ignored original public Figma renderer binary and genuine immutable CORS response-header capture (no new HTTP, no compiler or renderer calls). On isolated rebuilt guest SHA-256 1acb7e76ea05e4fa04dcc14345dcd22ae746e3d1d0ddf1fbe417495a455abb1f + host NULL-terminated metadata correction 43e6754, the genuine 30,411,604-byte body (SHA-256 825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d) was accepted by the real raw Fetch response in 152 ms. Guest allocation increased from 17,039,360 to 47,448,064 bytes (+30,408,704, approximately one buffer), not a JSON expansion. The actual guest Response reports status 200, cors, application/wasm, bodyUsed true after arrayBuffer consumption, exact length and matching first/last 16-byte samples. This is real byte transport evidence, **not** module compilation, original renderer linking, or application rendering. The separate combined-profile test `test/large-binary-wasm-stream.test.mjs` exercises an authored >4MiB actual valid Wasm via real compileStreaming and exported function; run only on the release including the explicit large Wasm profile.
