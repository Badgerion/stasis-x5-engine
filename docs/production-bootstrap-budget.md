# Production bootstrap memory regression (stage 3)

Stage 3's ICU4X / owned Intl data, worker/frame sources, Crypto and DOM
compatibility packages pushed the monolithic JS bootstrap above the existing
16 MiB initial guest memory and hard-cap contract. This is high-water
transient source/compile pressure, not a need to remove capabilities or
raise the policy ceiling.

Node and Rust now execute three trusted, deterministic phases: the full
page bootstrap (all prior capabilities and data), native enrollment of
the same owned Intl worker source, then enrollment of the same frame source
(and opt-in graphics installation if authorized). Each phase returns
normally and releases transient parser and host input allocations before
parsing the next one. No guest source, data, native Wasm, capabilities,
resource limits, or public API was removed. Phase execution boundaries
matter for the resulting snapshot heap: the guest fingerprint is domain
version 3 with the ordered JSON array of exact phase strings hashed, the
same on both hosts. Prior monolithic heap snapshots with the old
fingerprint are intentionally rejected, not accepted as equivalent.

## Exact before/after measurement

Same stage-3 checkout 0bf6b8c, same fixed clock (0), same packaged assets:

- guest.wasm SHA-256 731eee558dcb06c5fcce1316ba47184b86703fae65b6901554d68edc6e485df5
- guest.js SHA-256 8da805ac6844b8a53789649741de2d2924ae6e1ffa3db6f1407518cb484847e0
- layout.wasm SHA-256 59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab

| | Previous monolithic | Phased 6dde1d3 |
|---|---:|---:|
| Default initial memory | 17,367,040 B | 16,777,216 B |
| 4KiB pages | 4,240 | 4,096 |
| Full base snapshot | 2,463,062 B | 2,383,551 B |
| Explicit 16MiB cap | InternalError: out of memory | 16,777,216 B, same base bytes |
| Guest image fingerprint | ef5988767671b07bc678e2cf648bd49bed6b88a4df653e597fafd82117b8f4bd | 3ffa9675d690dce86225c02bb7d56e1752f0761f0c39d9c7f5feea6ba2d03e06 |

This is 589,824 bytes less initial guest memory and 79,511 fewer compressed
base bytes, not a throughput claim. Shared-host wall timing was noisy and is
not used as evidence. Source phases are not application scripts; the same
cap must continue to reject over-limit application allocation.

Reproduce on each exact checkout:

```sh
node --input-type=module <<'JS'
import {createBaseImage,baseImageInfo,decodeHeader} from './src/index.js';
for(const maxGuestMemoryBytes of [undefined,16*1024*1024]){
 try{
  const b=await createBaseImage({maxGuestMemoryBytes,clock:()=>0});
  const i=baseImageInfo(b);
  console.log(i.totalPages,i.memorySize,b.length,decodeHeader(b).guestImageSha256);
 }catch(e){console.log(e.message)}
}
JS
node --test --test-name-pattern 'full production bootstrap' test/base.test.mjs
```

The new capped production base creation and cold fork regression passed,
including Intl formatting, worker/crypto presence, hidden native enrollment
hook and rejection of a 32MiB allocation. Existing base/page-diff, pool,
Rust compatibility snapshot and Node/Rust interop regressions are retained
without relaxed expectations.
