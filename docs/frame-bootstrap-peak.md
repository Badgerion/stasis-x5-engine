# Bound transient isolated-frame bootstrap memory

The exact stage-four integrated runtime `729e072` passed default 16 MiB
bootstrap but failed the unchanged retained-pool three-tenant frame/data/
worker test. Instrumentation before the worker was created measured an
already expanded heap of **17,432,576 bytes** (same after worker setup).
All three tenants still preserved their own source, data, identity and
message order, but an expanded Wasm memory cannot shrink and therefore
cannot enter the 16 MiB pool.

The frame creator previously concatenated the retained, trusted DOM
bootstrap source and the per-frame realm enrollment source into one large
additional string, then compiled both together. The frame now passes the
two strings separately through its existing native creation route.
The native route validates both as strings and bounds their **aggregate
UTF-8 source bytes to the same 1 MiB cap**, validates capture independently,
then evaluates the DOM source first, frees its transient input and
result, and evaluates the realm enrollment source in the same child
context. The realm is reaped on either failure. Ordinary workers still
use the original one-phase source route and separately enrolled Intl
source. This is a trusted engine bootstrap split, not an app script
rewrite, a pool budget increase, or any change to origin, capture,
network or worker permissions. Snapshot fingerprints change normally.

Exact combined stage-four source and rebuilt WASI guest:

- Source commit: `7dcbcec28e55a1807fbfda3d2d4af33786718b73`.
- Guest SHA-256: `4c1ae1c501b54264e447c6713dcba24e4d956a0ee9fb5d0b9d62b7de597db5d8`.
- Workers asset SHA-256: `3c13a8ff0d75f8ccdc7320d00a8d052900af9f693098a7bfa6599eb514f8a2da`.
- WASI SDK35, identical locked stage-four nested Rust library and generation-correct WABT archive (verified cache); only native frame creation C and its JS caller changed.

Original unchanged regressions:

```sh
node --test --test-name-pattern 'same retained pool|full production bootstrap' test/frame-data-resume.test.mjs test/base.test.mjs
```

Both passed. Each tenant's setup snapshot retained exactly 16,777,216
guest bytes; six pool hits, zero fallbacks, one retained 16 MiB instance.
The original strict 16 MiB production bootstrap test also passed. This
is an exact resource regression correction, not general frame or
browser parity.

The affected native-guest JS suite ran 52 tests (Collator, Crypto, frame
capture/data/worker/iframe, Intl mixed/date, and worker behavior), 51 passed.
The one failure also reproduces on the separately integrated candidate:
new timer task batch serialization rejects a deliberately poisoned
Array.prototype.toJSON in the existing classic-worker authority test.
It is an independent timer scheduling regression, not a frame-memory or
realm-capture failure, and is tracked separately. The new test-only
aggregate ASCII/UTF-8 cap check also passed (1/1).
