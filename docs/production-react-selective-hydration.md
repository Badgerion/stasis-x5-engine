# React documentation selective hydration and Sandpack startup

## Runtime boundary

The previous React diagnostic clicked the article's unrelated Show Details
control and stopped after 20 turns; this was insufficient evidence that
selective hydration itself was missing. An actual nested Sandpack expand
control requests its own real lazy chunks. React's SSR node and Suspense
retry state can already survive a pending external script across a cold
snapshot (the new production React SSR regression verifies this).

Two concrete browser-interface gaps were found in the actual Sandpack
runtime:

- It assigns the iframe's `src`, then immediately stores
  `iframe.contentWindow` and accepts protocol messages only when their
  `MessageEvent.source` equals that reference. Returning null until the
  first iframe task prevented protocol registration. An explicitly
  approved connected iframe now exposes its messaging endpoint on the
  first read, without running author scripts or firing lifecycle events
  until the frame pump. An unauthorized or failed capture still returns
  null, remains bounded by the existing host policy, and reports its
  error during a later pump.
- Sandpack's cleanup calls `iframe.contentWindow.location.replace("about:blank")`.
  External-frame proxies now expose a write-only `location.replace`.
  A valid HTTPS URL goes through the existing exact authorized capture
  path; about:blank is inert retirement, not an ambient new document.
  The proxy does not expose the child's location address, DOM or host
  functions. The old proxy is inert after retirement; this is a bounded
  Stasis lifecycle subset, not a full browser WindowProxy implementation.

## Actual deployed application gate

```sh
python3 bench/realworld/prepare.py react
export STASIS_REALWORLD_REUSE_CACHE=1
export STASIS_REALWORLD_COOPERATIVE_CLOCK=1
# Optional: same-source native layout helper for this heavy captured article
# STASIS_REALWORLD_NATIVE_LAYOUT_HELPER=/path/to/native-layout-json
# STASIS_REALWORLD_LAYOUT_TIMEOUT_MS=120000
node bench/realworld/next-hydration.mjs freeze --sandpack-hydration
node bench/realworld/next-hydration.mjs restore --sandpack-hydration
```

The actual React documentation article and its deployed scripts are
unchanged. The gate uses the original nested button and scroll operation;
it only observes framework/DOM state and the genuine parent-frame
messages. It deliberately does not request unrelated Next route-data
prefetches. The captured public Sandpack document, runtime and bundle
are supplied via the exact authorized external document resolver.
There is no manual invocation of application callbacks, source
substitution, or manually fabricated compile message.

The actual wall-clock baseline proved that the first preview could
selectively hydrate, and that the real Sandpack client assigned its
own frame URL and sandbox attribute. With the early proxy patch the
first captured bundler emitted an initialized message; the original
SSR iframe was retained. The heavy instrumented page's wall-clock
timeout then fired before the next process could handle pending work.
The actual stack pointed to Sandpack's unregister function in chunk
`49ea8ca6.fbf16bbd46ce7906.js` calling the missing location.replace.

The stronger cold-start proof uses Stasis's explicit cooperative host
clock (30 ms per task, recorded epoch restored), so seconds of test
instrumentation and time outside the active runtime do not count as
application time. With the compact native layout changes, it observed:

- Nine actual lazy JS chunks loaded from the original React site.
- 1,666 fibers and 12 dehydrated Suspense boundaries before the targeted
  action; 4,167 fibers and zero dehydrated boundaries after seven turns.
- All six original Sandpack preview components were hydrated; the
  application itself set five preview URLs under its visibility policy.
- The original first SSR iframe remained the same object. The real
  bundler emitted its initialized message with its actual origin.
- 16,763,526-byte snapshot, restored in a new process in 3,065 ms.
- The frame, message proxy and original nested button identities all
  survived. The queued compile from the real parent client reached the
  upstream bundler after restoration, which returned a `start` message
  on the registered channel (observed channel ID 897823).
- No new capture resolver calls, new module requests, console errors,
  or unhandled rejections in the restore. Result:
  `NEXT_SANDPACK_STARTUP_COLD_PASS`.

These are observations of the specific public captures and explicit
host clock policy, not universal timing benchmarks. This passes the
React selective hydration, real frame startup, and registered compile
protocol gates. It does **not** claim the Sandpack preview application
has completed compiling or running; that is a separate worker/network
compatibility and application gate.
