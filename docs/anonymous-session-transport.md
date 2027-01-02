# Optional anonymous, exact-route host session transport

Stasis does not automatically send network requests or persist login
credentials. The normal NetworkPolicy interface and caller-owned transport are
unchanged. This optional **Node host adapter** uses those same durable
scope/sequence leases and response validation, plus an independently retained
anonymous cookie jar and bounded operation ledger. It is for a trusted
embedding that has independently obtained authorization to access the exact
anonymous disposable resource and explicitly admits the necessary routes.
It is not permission to visit, create, edit or share any real document, and
does not enable signed-in provider accounts, credential collection, scraping
around a refusal, or a general-purpose browser cookie store.

```js
import {createAnonymousSessionTransport} from 'stasis-x5-engine/session-transport';

// Caller has already obtained specific authorization for these hypothetical
// scratch endpoints; no real URL or credentials are supplied here.
const transport = createAnonymousSessionTransport({
  documentUrl: approvedScratchURL,
  anonymousCookieSession: true,
  routes: [
    {path: '/exact/scratch/bootstrap?resource=approved-id', methods: ['GET']},
    {path: '/exact/scratch/poll', methods: ['GET']},
    {path: '/exact/scratch/update', methods: ['POST']}
  ],
  requestHeaders: ['accept', 'content-type'],
  maxPending: 4,
  maxOperations: 128,
  deadlineMs: 30_000
});
// Configure only the NEW engine; never reconfigure a restored snapshot.
await transport.configure(newSession, {supervised: true});
await transport.service(newSession, {supervised: true});

// The host retains this exact object (e.g. in its own admission registry),
// keyed by transport.sessionKey, independent of guest lifetime.
const snapshot = await newSession.snapshotFull();
await newSession.close();
const restored = await manager.restore(snapshot);
await transport.service(restored, {supervised: true});
// Call service again for ready completions / new guest fetches while the
// supervised session is quiescent. No long poll blocks service itself.
```

Use the same methods with the ordinary synchronous Engine, omitting
`supervised`. The adapter never imports browser logins, environment auth,
cookie files, user account credentials, proxy configuration, or other
session jars. It requires a fresh independently admitted HTTPS document URL,
an exact path **including exact query** and explicit HTTP methods; no prefix
or wildcard admission. Plain HTTP is rejected except an explicit numeric
loopback test flag. Request credentials `same-origin` opt into cookies
previously set by the admitted service within this one session; `omit`
neither sends nor stores cookies; `include` is rejected. Guest-authored
Cookie/Authorization/proxy/forwarding headers are not accepted. Only
explicitly admitted header names are allowed. Cross-origin and worker
requests are denied; redirects are never followed (manual returns the
existing opaque response). TLS uses Node's usual verified transport. Host-only
cookies with Domain attributes are rejected; RFC path, expiry, HttpOnly,
Secure and SameSite checks are delegated to the library. Set-Cookie headers
are filtered before guest delivery. There is no guest document.cookie bridge.

## Continuation contract and loss boundary

- The adapter owns a random opaque host-only key distinct from its random
  guest lease scope. The key is stable across **guest** process restore for
  the lifetime of the retained host object. The cookies/key/ledger are **not**
  in guest snapshots or exposed by the guest API. A remote server can choose
  to return its own session values in a response body; don't admit an
  untrusted server or assume a generic content confidentiality filter.
- The ledger records the request fingerprint before dispatch, and never
  repeats an already observed send. A queued snapshot reused the same exact
  scope/sequence only receives the recorded outcome; a different fingerprint
  is denied. The original leased request is reauthorized before delivery.
  Pending HTTP may finish while the guest process is absent; only the next
  trusted service call can deliver the completion to a current guest. A
  retained outcome can be delivered to a restored older snapshot, but the
  external POST is not retransmitted. A monotonic high-water mark rejects
  unknown old lease IDs, including pending-admission denials; no unbounded
  tombstone set. Never branch a logical session to perform concurrent
  independent mutations using the same lease scope.
- A previously leased request missing from the host ledger is interrupted.
  Lost host process/ledger is **not** recoverable from a snapshot or the key:
  a new adapter has a new scope, fails the old guest's scope validation, and
  cannot silently resend a possibly committed mutation. A durable datastore
  implementation (transactionally recording send intent/outcome prior to
  dispatch) is future work; this implementation is deliberately in-memory.
  Network errors, timeouts, overflow and cancellation are terminal outcomes;
  they do not establish whether a remote mutation happened. No automatic
  retry or claim of remote exactly-once semantics.
- `revoke()` clears host cookies and retained response bodies, aborts in-flight
  requests, and denies later work. Already dispatched effects cannot be
  undone. Do not call the guest operations concurrently with `service()`;
  the supervised engine itself permits one operation at a time.

## Bounded scope

Default limits: 128 operation records (1024 cap), 4 in-flight requests (32
cap), 1 MiB response body (4 MiB cap), 8 MiB retained response budget (64 MiB
cap, response body/headers/URL/metadata); 32 host cookies, 16 KiB serialized
jar (128 cookie / 64 KiB cap); 30-second wall deadline (120-second cap).
Existing NetworkPolicy 1 MiB request body and 64-header limits also apply.
Response header parser capped at 16 KiB. Oversized body aborts even for an
unknown-length chunked response; there is no unbounded stream or stream
replay in the guest. No compression negotiation; compressed responses fail
closed rather than permit decompression bombs. Host jar retains no more than
its configured bound, with invalid or excessive updates rejected. At
retention exhaustion interrupted completions preserve the no-resend
tombstone. These are logical admission limits, not total process RSS limits.
One adapter per trusted logical session; the embedding owns overall host
session admission, resource quotas, trusted DNS/endpoint selection (not an
SSRF filter for arbitrary user-controlled hostnames), and host key privacy.

## Maintained upstream components

- Cookie parsing, rules and the in-memory jar use pinned [tough-cookie
  6.1.1](https://github.com/salesforce/tough-cookie) (BSD-3-Clause); npm lock
  integrity pins it and the transitive tldts/tldts-core 7.6.10
  (MIT) public-suffix libraries. See [CookieJar API](https://github.com/salesforce/tough-cookie/blob/master/api/docs/tough-cookie.cookiejar.md).
  The package dependency is optional: only the explicit transport subpath
  imports it; core Stasis remains dependency-independent.
- [Node 18 HTTP](https://nodejs.org/download/release/v18.20.6/docs/api/http.html)
  and HTTPS provide native transport and streamed bounded reads, with no
  automatic redirects, no auto retry, no global agent reuse. No new guest
  asset/compiler/DOM or snapshot-layout change.

## Proof

`npm run test:session-transport` runs only actual local numeric-loopback
HTTP fixtures. It creates a genuinely anonymous cookie session (no login),
sends one real mutation and one held GET, freezes queued and leased images,
closes the guest, and restores both in distinct supervised processes.
The original poll completes while no guest is running; both restored images
receive the retained authorized results without repeating the POST or GET.
It exercises real cookie path/host/secure restrictions, omission and
non-exposure, exact route/method/query/authorization/cross-origin denial,
redirect non-follow, revocation, chunked response overflow, deadline,
concurrent admission, old denied queued snapshot, missing host lease,
retained-response overflow without re-send, and ledger capacity denial. No live outside endpoint is contacted by the test.

Exact integration base: `c04f6659020b2e6433976808f199a564bb792e12`. Latest local run: 2/2 tests passed, 7.15 seconds, distinct actual process PIDs 34→46→58, queued/full image 1,865,346 bytes and leased/full image 1,864,609 bytes, one real POST and one real long-poll for both restores, seven explicit policy denials, zero retained bytes after revocation. Bounded test held exactly four server requests; response retention overflow replay produced no second request. Packaging dry run includes only the optional adapter, types and doc; library lock pins integrity. No provider endpoint or credential used.
