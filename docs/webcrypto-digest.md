# Resumable WebCrypto digest (upstream-first)

The deployed VS Code workbench's extension-host iframe URL construction uses
`crypto.subtle.digest('sha-256', TextEncoder.encode(...))` (observed public
workbench source, SHA-256 prefix 397bb014; operation hashes its parent origin
and stable UUID). The original Stasis asset exposed entropy but no SubtleCrypto.
This change implements the actual public digest operation; it does not replace
the application's code or spoof the hash.

## Source and scope

- [WebCrypto digest](https://w3c.github.io/webcrypto/#SubtleCrypto-method-digest),
  [WebIDL BufferSource byte copies](https://webidl.spec.whatwg.org/#dfn-get-buffer-source-copy),
  and [HTML secure contexts](https://html.spec.whatwg.org/multipage/webappapis.html#secure-contexts).
- The implementation is the portable MIT-licensed
  [@noble/hashes 2.5.1](https://github.com/paulmillr/noble-hashes) package,
  exact npm tarball integrity SHA-512 in `guest/crypto/build.mjs`. The complete
  upstream MIT notice is included in the generated `assets/crypto.js`.
  No runtime download, Node crypto, external digest service, or host call.
  Reproduce with the repository's locked esbuild version:
  `npm pack @noble/hashes@2.5.1`, then
  `node guest/crypto/build.mjs /path/to/noble-hashes-2.5.1.tgz`.
- SHA-1 (legacy interoperability only), SHA-256, SHA-384 and SHA-512, ASCII
  case-insensitive algorithm names. BufferSource bytes are copied during the
  call, after reading the algorithm name; offset/length, detached buffers,
  mutation and transfer are covered by official vectors. The Promise resolves
  later through the guest's own bounded digest task queue, not an author
  timer or a host Promise. Queue and hash state live in the resumable heap;
  page, sandbox frame and native dedicated worker each have their own state.
- Maximum digest input 256 KiB; maximum 16 pending jobs and 1 MiB aggregate
  pending input **per realm**; excess rejects with QuotaExceededError.
  Resizable and shared buffers are not accepted by this unannotated WebIDL
  BufferSource. Larger inputs are not streamed or silently truncated.
- New digest exposure uses the configured document HTTPS/ordinary loopback
  HTTP origin (or current Stasis location if no scoped NetworkPolicy exists),
  and a worker/frame inherits its owner decision at creation. This is a
  bounded compatibility check; Stasis is not implementing every HTML secure
  context ancestor/trustworthiness rule or a browser-equivalent security
  boundary. Existing network authority and entropy gates are independent.
  Insecure contexts do not expose working digest; no extra permissions,
  credentials or key access are introduced. Key-management, encryption,
  decryption, signatures, deriveBits, and other SubtleCrypto algorithms
  are **not** implemented. This is not full WebCrypto parity.

## Verification

Source commit `149f3c36728dd84d3f616d5031199794d4eabf1e`, standalone
source-position candidate artifact:

| Asset | SHA-256 |
|---|---|
| guest.wasm | 17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061 |
| guest.js | 06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4 |
| layout.wasm | 59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab |
| crypto.js | 05c34d342f13a2cdfda77988b03264f33ca4cebf511ea73e3eee756f2c15e358 |
| workers.js | 809c7214f335f2595b14d610541e1e9c5151e6f07f68adec5452f7b8fd3f38bd |

WPT official, unmodified source at [2aa891eb3024f058cba64dd21b947b49320ecafd](https://github.com/web-platform-tests/wpt/tree/2aa891eb3024f058cba64dd21b947b49320ecafd).
Extract these exact paths from that commit into a local directory (not
redistributed here; upstream license applies):

- resources/testharness.js
- WebCryptoAPI/util/helpers.js
- WebCryptoAPI/digest/digest_test_data.js
- WebCryptoAPI/digest/digest.js
- WebCryptoAPI/digest/digest.https.any.js

```sh
node bench/conformance/webcrypto-digest.mjs /path/to/pinned/wpt
node --test --test-concurrency=1 test/crypto-resume.test.mjs test/worker-resume.test.mjs test/iframe-resume.test.mjs test/frame-workers-resume.test.mjs
```

The runner checks exact file SHA-256, actual upstream harness completion,
expected count 116 per realm, every subtest status and overall harness
status. No assertion emulation. Genuine packaged guest passed **116/116
window + 116/116 native dedicated worker**; both harness statuses 0.
Includes exact hash vectors (empty, short, medium and 90 KiB long),
mutation/detachment during and after digest, mixed case, unsupported
algorithms, and missing algorithm names. Other WebCrypto/WPT operations
and full browser comparison remain outside this evidence.

Local regressions cover NIST "abc" vectors, DataView and typed-array
subranges, unsupported operations, access/receiver checks, queue count and
aggregate admission, maximum-sized SHA-512 output versus independent Node
test-only oracle, document/frame/worker secure and insecure context
exposure, promise and Crypto/SubtleCrypto identity across snapshot,
and separate-process restore. VS Code extension-host execution is tested
separately against the combined candidate; the isolated digest proof is
not full VS Code application parity.

Observed local results: 31/31 combined original crypto/worker/frame/iframe
regression run (before the final aggregate-limit case was added), and
6/6 final strengthened crypto test run. The latter forces both page
and worker digest jobs to be queued but unexecuted before a fresh OS
process restores the snapshot; both resolve to the genuine digest afterward.
