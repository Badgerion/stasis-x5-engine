# Worker messaging and ImageData (section 1)

Runtime candidate fingerprint
`c7819f81e01a68d5ba7d7e5463081a9feee27e6ff45bf1a7684efb5098e632c7`,
runner local-wpt-service-v4 unchanged
`fb5ef05348230de499b8edbd6f6f05dbccf86e19723f54d9bf16c2458ad1d996`.
Native Wasm assets are unchanged. This is a JS bootstrap change used by
both Node and Rust hosts; full repository regression verification is required.

- Add the actual realm-local MessageEvent prototype class string for worker,
  page and frame event dispatch. Existing message event fields and source
  authority are unchanged.
- Convert transfer list elements to WebIDL object sequence before performing
  transferable validation. Primitives throw TypeError; duplicate or
  non-transferable objects retain DataCloneError. No partial native detachment.
- ImageData has private realm-owned pixel state and true prototype identity.
  The structured-clone graph preserves the decoded typed-array and backing
  buffer aliases, including nested/duplicate ImageData references. Real
  destination constructor adopts the decoded pixel bytes. The existing
  bounded sRGB / 8-bit RGBA profile is retained; unsupported pixel formats
  are not claimed. Detached or resized pixels cannot be cloned; revalidate
  after author getters before native transfer commit. ImageData itself is
  cloneable, not transferable.

## Measured candidate results

The original direct ImageData case previously timed out because the worker
received a flattened ordinary object with no data getter (confirmed by an
actual worker error: TypeError while writing pixel zero). The new runtime
fixes that cause. All 45 targeted tests passed, including cross-process
queued ImageData worker restore, MessageChannel messaging, type/graph
identity, transfer atomicity, forged receiver rejection, and existing
canvas/worker/frame regressions.

Same original 14-case DedicatedWorkerGlobalScope directory on pinned
stable WPT revision `378208ebc46feee452369329e2c06599f1d27ac8`, with prior
20-second child deadline: 13 pass, zero fail, one timeout (31 observed named
subtests pass). The unmodified nested-array ImageData test now exceeds the
child deadline during its large pixel-check workload. A separate controlled
real worker probe checks every one of its 180,000 pattern bytes and passes;
that is not an upstream WPT pass. The 120-second original test is pending.
Reentrant resizable-buffer shrink is rejected before transferring an
unrelated buffer (controlled probe).

[Raw official directory report](conformance-reference/image-data-v6-dir.json.gz).
Full JS/Rust regressions and the fixed 86-case reference comparison are
pending at this candidate checkpoint. No section 1 checkbox is complete from
this increment alone.
