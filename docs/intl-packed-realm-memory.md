# Lossless packed Intl string memory correction

After the phased production bootstrap correction, the default 16 MiB base
fit, but the original three-tenant retained-pool frame/data/worker x6 fixture
grew its Wasm memory when creating each frame (before starting a worker).

That meant the pool **correctly discarded** expanded memory instances:
WebAssembly memory cannot shrink, and it must not reuse an instance with
a different memory size. No pool/isolation behavior or test was changed.
The actual regression was retaining Unicode-wide packed locale strings
in the owner heap, leaving too little memory for an ordinary frame.

QuickJS stores an entire string with two-byte code units when any code
unit exceeds Latin-1. The largest packed table (dates) has 464,277
code units but only 628 non-Latin-1 separators, making the whole raw
string wide. Similarly currencies and units have non-Latin-1 characters.
The source is engine-owned and used in new workers, so even a mostly-ASCII
table needlessly consumes wide strings at multiple points.

The generator now applies lossless JSON Unicode escapes to non-ASCII code
units inside each packed string. The existing lazy JSON.parse then yields
the exact original Unicode values, including surrogate pairs. No locale
data, format pattern, Intl capability, authority, pool budget, or runtime
implementation is removed. It uses existing JS and requires no native
rebuild.

- Old generated source: SHA-256 d8e4a028ceb22cefc0ab1214df2e9f7302a2266adf059d364c1e28bbb1022b2a
  (681,545 bytes).
- New generated source: SHA-256 030deee6856f376b4bc316704d4ef9afc0f47446344f4c92bba4e51a740f0622
  (688,949 bytes, entirely ASCII).
- Parsing all eight original and new JSON table strings, serializing
  their resulting ordinary JSON objects, yielded exactly byte-identical
  data, SHA-256 1b5d45fff8c4d264c4d3cfff3ee641814774cd6c42c475b029e43f8eb26aff8a.
- Re-running `node guest/generate-intl-data.mjs` under the pinned Node
  24.24.0 ICU 78.3 reproduced the new asset byte-for-byte.

## Actual tenant test

Same phased stage-3 guest (before c153e96 asset, after f7d50b2, same
native Wasm SHA 731eee558dcb06c5fcce1316ba47184b86703fae65b6901554d68edc6e485df5).

| Metric | Prior wide packed strings | Lossless ASCII packed strings |
|---|---:|---:|
| Guest after frame creation | 17,235,968 B | 16,777,216 B |
| Guest after worker setup | 17,235,968 B | 16,777,216 B |
| Tenant setup snapshots A/B/C | all 17,235,968 B guest | all 16,777,216 B guest |
| Retained instances after all six leases | 0 | 1 |
| Pool hits | 1 | 6 |
| Pool fallbacks | 3 | 0 |
| Tenant semantics and authorized capture | preserved | preserved |

Before: the original unmodified test failed `stats.idle === 1` (actual
0); instrumented diagnostic measured the above memory and pool counters.
After: diagnostic assertions passed, then the original **unmodified**
test also passed after restoring the exact original test file. The test
still checks isolated tenant marker, source, data, exact queued worker
message order after restore, narrowed host authority and pool retention.

```sh
node --test --test-name-pattern 'same retained pool' test/frame-data-resume.test.mjs
node --test --test-concurrency=1 test/frame-data-resume.test.mjs test/intl-resume.test.mjs test/intl-mixed-date-resume.test.mjs test/collator-resume.test.mjs
```

Actual targeted results: 14/14 pass, including 2.44 MB captured frame
data, exact ICU number and mixed date-time matrix, Unicode segmentation,
collation, worker-owned Intl including new workers after cold restore,
and the three-tenant retained pool regression. The guest fingerprint
changes because the owned source bytes changed; old snapshots must not
be treated as equivalent.
