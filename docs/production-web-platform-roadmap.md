# Production web-platform compatibility roadmap

Agreed January 2, 2027. This is the next milestone for **Stasis**, not Hollow.
It builds upon the [upstream-first milestone](upstream-compatibility-checklist.md),
not a replacement for it. The outstanding Figma scene/graphics and authorized
Google Docs editing gates remain open there. Stage 4 verified 12/15 of that
checklist (335 JavaScript tests, 175 Rust tests, 100 selected WPT subtests,
35 prior application/compiler gates, and actual VS Code cold continuation).
These are evidence of progress, not an estimate of the entire web platform.

## Architecture and completion rules

- Stasis owns portable live execution state: guest JS heap, DOM, realms, queues,
  framework state and portable browser state. Resource adapters provide real
  external capabilities under host policy, with explicit reattachment.
- No resident Chromium/WebKit/Firefox process as a runtime dependency or fallback.
  Reference browsers are allowed exclusively as external verification oracles.
- Prefer maintained upstream modules and standards-generated bindings over
  bespoke compatibility implementations; verify license, portable compilation,
  memory/resource bounds, security updates and snapshot semantics before adopting.
- No website-specific API spoofing, access-control bypass, fabricated rendering,
  or false success on shell load. Do not expose unavailable capabilities as real.
- Preserve actual cold termination/restore, host isolation and versioned
  snapshot compatibility. A feature that cannot resume its external resources
  reports the limitation; never silently replay side effects.
- Check each box only with evidence on an exact tested commit merged to main.
  The percentages below are **release targets**, not current scores. Keep
  denominators and all failure categories visible. Pinned suites, runner commands,
  reference versions, environment, limits, reports and reproducible fixtures
  are part of the evidence.

## 1. Full web-platform conformance (in progress)

### Test infrastructure and scoreboard
- [x] Pin and inventory the complete upstream [Web Platform Tests](https://github.com/web-platform-tests/wpt)
  manifest and [Test262](https://github.com/tc39/test262) tree. Record suite
  revisions, case/variant identifiers, test types and raw corpus totals.
- [x] Map the full inventory to maintained web-feature/language-feature groups and
  publish per-feature totals, beyond the existing test-type and directory counts.
- [ ] Build scalable upstream-harness integration for window, worker, multi-realm,
  HTTPS/multi-origin/server-dependent, reftest/visual and testdriver/manual cases.
  Run sharded/resumable batches with bounded wall time, memory and artifacts.
- [ ] Publish a machine-readable result ledger and per-feature coverage report:
  pass/fail/timeout/crash/harness-error/not-run/manual/unsupported prerequisite
  and genuinely inapplicable distinct; no silent exclusions. Test cases and
  assertion counts are separate units. For inventory-only or not-run cases,
  do not invent a subtest denominator. Publish raw total test-case coverage
  alongside the shared applicable assertions and documented scope.
- [ ] Establish independent Chromium and Firefox reference runs on the same
  pinned standards corpus; define the shared applicable reference profile
  before judging Stasis's score. Preserve failures and unsupported cases in
  the full-corpus report, including reference failures separately.
- [ ] Integrate Test262's actual harness, metadata, async/negative/module variants
  and exclusions; version the language feature support report.
- [ ] Rank generic gaps by failing clusters and their impact on real web workloads;
  tie each compatibility change to upstream regression tests and a portable
  cold-continuation test as appropriate.

### Coverage expansion
- [ ] HTML parser, DOM/WebIDL, custom elements, shadow DOM, events, navigation,
  history, focus/input, forms, file APIs, text selection/editing and accessibility.
- [ ] CSS parsing/cascade/selectors, layout, transforms, stacking, painting,
  compositing, fonts/text shaping, SVG, responsive geometry and animation.
- [ ] ECMAScript, ESM, promises/tasks and nested WASM across worker and iframe realms.
- [ ] Workers/service workers, messaging, structured clone, storage, IndexedDB,
  Cache Storage, streams, resource loading and network interfaces.
- [ ] Prove major feature families preserve live state through real process
  termination; no website-specific replay or reconstructed application state.
- [ ] Reach the release targets in section 6, with raw coverage by feature and
  all open unsupported/harness/manual areas documented.

## 2. Real networking and browser identity

- [ ] Bounded profile-scoped networking adapter: DNS, TLS certificate validation,
  HTTP/1.1, HTTP/2 and HTTP/3 where host-supported, redirects, caching,
  connection management, streaming, WebSocket, and cancellation/deadlines.
- [ ] Standards-compliant Fetch/XHR with origin/referrer/credentials rules,
  CORS/preflight, CSP, mixed content, secure contexts, request metadata,
  authentication, downloads/uploads and controlled host egress.
- [ ] Durable encrypted per-profile cookie and storage authority with Domain/Path,
  expiry, Secure, HttpOnly, SameSite, partition keys and explicit third-party
  cookie policy. Document cookies and storage for tabs/frames/workers and
  correct cross-origin/tenant isolation.
- [ ] Real authorized authentication/session lifecycle, logout/revocation and
  cold-restored navigation/requests. No credential harvesting or replay of
  unrelated provider sessions. Truthful browser identity and capability metadata.
- [ ] Define reconnect/retry/idempotency semantics for external resources;
  never assume persistent IP, live sockets or server state across serverless
  wakes. Test expiry, connection loss and no duplicate side effects.
- [ ] Verify on controlled multi-origin fixtures, appropriate upstream tests and
  explicitly authorized real-session workflows.
  
Reference: [WHATWG Fetch standard](https://fetch.spec.whatwg.org/).

## 3. Graphics and media

- [ ] Complete genuine Canvas 2D, SVG, text shaping, paint and compositing
  correctness with upstream reftests and actual pixel comparisons.
- [ ] WebGL 1/2 and WebGPU: shader compilation/execution, resource lifetime,
  buffers/textures, readback, framebuffer and context/device loss. Evaluate
  maintained [wgpu](https://github.com/gfx-rs/wgpu), ANGLE or software
  rasterization components; record adoption decisions, licenses and costs.
- [ ] Media element decode/playback/seeking, Web Audio, WebCodecs and
  Media Source Extensions, with actual audio samples/frame outputs and timing.
- [ ] WebRTC/data channels and permitted media-device access with genuine
  connection semantics; do not fake remote connection or live audio/video.
- [ ] Define supported CPU-only/serverless and GPU-enabled host profiles.
  Real external GPU/media resources require bounded recreation/checkpointing,
  not raw host pointer snapshots. Test context loss, reconnection and fresh
  process reattachment. Document device/codec/DRM restrictions honestly.
- [ ] Run targeted conformance (including [WebGPU CTS](https://github.com/gpuweb/cts))
  and real media/graphics workflows with visible outputs before and after restore.

## 4. Permissions, security and real device capabilities

- [ ] Origin/profile-scoped permission query, grant, deny/revoke and prompt
  model; secure contexts, transient activation, Permissions Policy and
  iframe sandboxing. All trusted authorization occurs outside untrusted guest.
- [ ] Real device-capability adapters: camera/mic, geolocation, clipboard,
  notifications, file picker/file access, WebAuthn/passkeys where supported.
  Explicit user consent, truthful unavailable/revoked behavior.
- [ ] Browsing context/site isolation, storage and cookie partitions, resource
  and memory limits, sandbox escape protection, host policy and safe snapshot
  admission/integrity, privilege separation, cross-tenant isolation.
- [ ] Verify permission behavior before/after freeze/restore, revoked grants,
  changed hosts and expired credentials; never carry authorization to a
  different origin/profile/tenant. Test adversarial isolation and run
  security review/fuzzing, dependency and vulnerability checks.
- [ ] Document security boundary and operational requirements for hosts
  (network policy, storage encryption, device access, secrets, upgrades).
  
## 5. Independent top-sites matrix

- [ ] Freeze a versioned [Tranco](https://tranco-list.eu/) ranking, with exact
  archived list ID/hash; audit the complete top 100, then 1,000, then 10,000.
  Include a separate pre-registered stratified sample across geographies,
  languages and application categories (commerce, news, search, maps,
  productivity, editors, media, social, education and government).
- [ ] Publish predeclared workflows and metrics; browser reference runs must
  use equivalent viewport, locale, permissions and input, with no Stasis-only
  success criteria. Measure public navigation, network/load, rendered content,
  screenshot/layout similarity, and real interaction with assertions.
- [ ] Test a meaningful interaction, freeze, terminate old process, restore on
  fresh process and continue the workflow. For authorized test accounts and
  disposable documents, prove genuine authenticated session continuity.
- [ ] Low-rate repeatable runs with bounded time/data, respect site access controls
  and applicable restrictions, no unsolicited writes or account changes.
  Blocked/login-required/unreachable/unsupported/timeout/failed remain visible
  in raw denominator. Report accessible-site and unfiltered success rates
  together; no cherry-picking sites or dropping failures after measurement.
- [ ] Publish per-site/category/rank results and failure clusters, separate
  deterministic pinned fixture regressions from dated live-web results,
  compare reference engine behavior, and retest on release candidates.
- [ ] Treat existing heavy-app gates as permanent regressions, not the
  representative site sample. Finish the previous milestone's open gates
  with authorized fixtures.

## 6. Release criteria and operational proof

- [ ] At least **95%** pass on shared, applicable reference-supported WPT
  assertions with the full pinned suite's raw case coverage/unknowns and
  per-family result distribution published. Predetermine scope and do not
  shrink it to raise score; unrun eligible tests cannot count as passes.
- [ ] At least **95%** successful public-page workflows across accessible sites
  in fixed top 1,000; also publish full top-1,000 raw success rate with
  exclusions and results by category/rank. Run and publish top-10,000 matrix
  and stratified sample as broad evidence, not a success-only selection.
- [ ] At least **99%** cold continuation success across successful pre-freeze
  workflows; publish failure reasons, total eligible workflow denominator
  and combined navigate-to-continued-interaction rate.
- [ ] Zero known cross-tenant data leaks or unresolved critical security failures;
  documented threat model, targeted negative tests and review.
- [ ] Measured cold-start, restore, snapshot-size, memory/CPU/time distributions
  on actual constrained serverless hosts, with hardware/host limits and
  deployment configurations. Report p50/p95/p99 and failures or OOMs;
  compare CPU-only and GPU-enabled profiles honestly.
- [ ] Full existing JS/Rust regression suites, pinned conformance, prior
  real applications/compiler gates, resource isolation and cross-process
  restoration on the exact final release files; fix regressions before merge.
- [ ] Publish reproducible evidence, known unsupported APIs/profile differences
  and versioned compatibility contract. A production target is not a promise
  of 100% parity with every Chromium, Firefox or Safari feature.

## Progress log

- Baseline: [Stage 4 validation](upstream-stage4-validation.md). 12/15 previous
  items verified on main, three fixture-gated items remain. Start with
  section 1's inventory, runner and baseline before choosing implementation
  clusters. Other sections are explicitly not started in this milestone.
- First production increment: [complete pinned inventory and executable ledger](production-conformance-infrastructure.md)
  tracks 136,130 WPT case variants and 103,970 independent Test262 execution
  variants. Full runtime/runner fingerprints and explicit failure, timeout,
  unsupported and unrun categories are mandatory for aggregate results.
  The [independent reference profiles](production-reference-profile.md)
  establish a separate aligned stable corpus and genuine Chrome/Firefox
  reference assertion intersection. A same-revision 86-case Stasis shard
  produced 145 matched passing reference assertions, with all 2,144,324
  shared passing reference assertions accounted for, including unrun and
  unmatched. These are initial measurement tools, not a completed
  conformance runner or a release score.
- Second production increment: [bounded full-inventory Test262 variant runner](production-test262-ledger.md)
  executes actual guest scripts/modules with disjoint sharding and explicit
  prerequisites. 90 actual variants: 55 pass, seven genuine Temporal failures,
  28 unsupported host/stage cases, 103,880 unrun. This is diagnostic evidence,
  not a complete Test262 pass. Preserve the finite prior Test262 regression.
- Third production increment: [bounded official WPT local HTTP(S) service](production-wpt-local-service.md)
  executes genuine generated window documents, external classic scripts,
  native Fetch through upstream endpoints, server substitutions and
  certificate-validated loopback TLS. Real CORS no-preflight window case
  passes all 15 assertions across domains, ports and protocols. The same
  86-case matrix unlocks eight formerly unsupported cases to actual assertions;
  its source and service profiles remain separate. Worker/iframe resource
  execution, testdriver and whole-platform coverage remain open.

- Fourth production increment: [maintained feature rollups](production-conformance-features.md)
  account for both complete WPT inventories (880 official feature labels per
  pin) and the independent Test262 inventory (199 labels), with exact
  revision locks, real ledger outcomes and explicit unmapped/unrun totals.
  The Temporal label identifies 13,562 independent variants; seven have
  measured missing-feature failures. Full feature execution remains open.

- Fifth production increment: [genuine upstream dedicated-worker service](production-wpt-worker-service.md)
  executes original generated worker wrappers, literal same-origin
  importScripts graphs, remote harness messages and tagged worker-origin
  network requests. The original CORS no-preflight worker and window
  variants both pass 15/15 assertions; response URL variants both pass
  4/4. The same 86-case matrix now runs the worker AbortSignal.any case;
  actual failure evidence and a separate WebCryptoAPI cluster are tracked.
  Standalone/module/shared/service workers and frame execution remain open.

- Sixth production increment: [standalone workers and bounded frame service](production-wpt-frame-service.md)
  runs original standalone worker test bodies and genuine static captured
  iframe documents/scripts using the existing host policy. The same
  86-case matrix gains one actual passing standalone worker assertion;
  the selected DedicatedWorkerGlobalScope directory has six passing and
  one failing assertion. Controlled opaque and cross-origin frame roundtrips passed
  separately, while the original HTTPS Presentation sandboxing test
  loaded the actual child but timed out on a missing parent.window
  alias. This produces concrete runtime evidence, not an iframe
  conformance claim. Dynamic and same-origin browsing contexts remain open.

- Seventh production increment: [measured cross-realm runtime corrections](production-cross-realm-runtime-v4.md).
  Actual AbortSignal.any worker/window tests pass all 28 named subtests;
  standalone worker onmessage passes all four. Restricted frame aliases
  let the genuine Presentation sandbox test reach its assertion, which
  still fails because PresentationRequest is missing. Same stable 86-case
  matrix: 13 pass, 18 fail, 2 timeout, 51 unsupported, 2 error; 169 passing
  and 94 failing observed named subtests, 164 reference-matched passes.
  Full Node 340/340 and Rust 175/175 regressions passed. The broader
  conformance checklist remains open.

- Eighth production increment: [window-launched classic worker coverage](production-wpt-window-workers.md).
  All 11 formerly unsupported cases in the fixed DedicatedWorkerGlobalScope
  directory can execute the genuine original parent/worker scripts. The
  directory now has 9 pass, 3 fail, 2 timeout. The fixed 86-case matrix
  gains 15 passing structured-clone message subtests (14 passing cases,
  184 passing and 94 failing observed named subtests, 179 reference-matched
  passes). MessageEvent branding, null transfer-list element handling and
  ImageData clone timeouts are measured generic runtime gaps. Runtime
  fingerprint unchanged; no full-platform coverage claim.

- Ninth production increment: [worker messaging and real ImageData cloning](production-worker-image-data.md).
  Genuine MessageEvent class identity, transfer-list WebIDL conversion and
  typed pixel data/alias preservation close four of the five remaining
  measured worker cases (13/14 pass, zero subtest failures at the 20-second
  profile). The final unmodified array pixel test exceeds the time budget;
  extended test errors. A separate original-harness diagnostic reaches
  128 MiB cap, then at 512 MiB allocation limit interrupts after reaching
  469 MiB. Controlled complete pixel-pattern check passes but is not an
  official WPT pass. Full Node 342/342 and Rust 175/175 regressions passed;
  same fixed 86-case matrix unchanged. This identifies resource-profile
  and harness-scaling work, without raising default engine limits.

- Tenth production increment: [explicit scalable harness output profile](production-wpt-headless-output.md).
  The upstream public output setting eliminates verbose per-call assertion
  records, while preserving the genuine original tests and named verdicts.
  Separate headless profile reaches 14/14 dedicated-worker cases and
  32 passing named subtests within the existing 128 MiB cap; default
  remains 13/14. Paired fixed 86-case sample has identical statuses,
  including all failures. Independent unfiltered SHA-256-ordered first
  128 manifest cases: 4 pass, 11 fail, 4 timeout, 108 unsupported, 1 error.
  Reports retain every category; new evidence prioritizes broader
  executor/resource/realm support. Runtime remains unchanged.
