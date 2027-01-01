# Next.js hydration and realtime clock

This increment addresses concrete behavior seen in the public React and
Dillinger deployments. It does not substitute application code or assert
full browser or Next.js compatibility.

The DOM now implements a live, indexed and iterable
`document.getElementsByName()` result (HTML elements only, excluding inert
template contents and shadow-tree descendants), and reflects `ariaLive`
and `role` to their actual attributes. The Next App Router route announcer
on Dillinger was failing during hydration because getElementsByName was
missing. Text input and textarea selection now records UTF-16 positions,
selection direction and select events across resumption; the actual
Dillinger document-title input calls focus and select in a React ref
callback. Selection APIs on unsupported input types report null or throw
InvalidStateError as appropriate; this is not full keyboard/IME behavior.

## Native Date clock

QuickJS's Date uses the WASI realtime clock (not the separate performance
or timer callback). Previously the WASI import returned success without
writing the timestamp, making Date.now() and new Date() report the epoch.
Both Node and Rust hosts now write the injected epoch millisecond clock
in WASI's little-endian u64 nanosecond format, with pointer bounds, finite
nonnegative value checks and overflow handling. Unavailable WASI monotonic,
process and thread CPU clocks return NOTSUP, rather than ambient time or
incorrect timestamps. JavaScript performance.now() retains its separate
monotonic time-origin logic. Captured Date objects retain their original
time; new Date and Date.now after restoration read the newly supplied
host clock, including in reused pool instances and dedicated workers.

Tests exercise explicit main/worker clocks, tenant clock replacement, and
Node → Rust → Node Date snapshots using distinct fixed clocks.

## Actual deployed Next docs proof

```sh
python3 bench/realworld/prepare.py react
node bench/realworld/next-hydration.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/next-hydration.mjs restore
```

The original React documentation page
[State: A Component's Memory](https://react.dev/learn/state-a-components-memory)
is a deployed Next.js Pages Router application. The gate checks the actual
hydrated React root and button, clicks its existing Dark Mode button, and
requires the real document theme and local persistence to change. In a
new OS process it verifies the exact visible state and original Next
root, router and both theme button objects, then clicks Light Mode and
checks that the application reacts. The observed frozen snapshot was
11,251,555 bytes and cold restore 821 ms; single observations, not
controlled benchmarks.

The same cold-restored client also navigated through the actual documentation
link to [Responding to Events](https://react.dev/learn/responding-to-events).
The genuine same-origin Next route data loaded (including the actual anonymous
HEAD response; GET and HEAD caches are separate), URL and router path
changed, visible heading became Responding to Events, and the root and
router identities persisted. No errors or unhandled rejections were
observed. The title was still the previous page's title at the first
navigation assertion. This is a real interactive **outer-site** hydration
and route gate, not the separate Sandpack gallery: the six sandbox preview
iframes initially had no mounted source and are still unverified.

## Dillinger diagnostic

The unmodified Dillinger App Router deployment advanced past its
getElementsByName failure and mounted its document-manager UI. The
previous zero-clock bug produced duplicate local document IDs `0` and
`0`; with the fixed host realtime clock, clicking New Document produced
distinct timestamp IDs and visibly added the new document. It also wrote
the two distinct records to local storage. The actual title-edit input
exposed the missing select method fixed above.

The full Monaco editor and rendered markdown preview are not proven.
Even with narrowly permitted official Monaco 0.55.1 CDN script captures
(the package's public /min/vs/ assets only), the AMD loader reports a real
script initialization error after fetching its main editor and worker
modules. The app's preview sanitization code separately expects
DOMParser.parseFromString or document.implementation.createDocument;
these are not present. No sanitizer bypass, fake editor, or substituted
rendered output is used. Third-party telemetry/advertising remains
excluded from the diagnostic. The original gallery and Dillinger editor
readiness checks remain separate from the strict Next docs pass.

### Strict local Dillinger draft manager pass

```sh
python3 bench/realworld/prepare.py markdown
node bench/realworld/dillinger-drafts.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/dillinger-drafts.mjs restore
```

A separate actual App Router feature gate now verifies the document
manager independently of Monaco. Clicking New Document created a new,
unique timestamp ID; clicking Edit title selected the entire actual input's
20 UTF-16 units. The title input's normal events and Enter committed
`Stasis first draft.md`, and the site's Save Session button persisted
both actual document records with distinct IDs. After cold restoration,
the exact visible names, current draft and persistent file records
matched, the original actual New Document button retained identity, and
the same UI created, renamed and saved `Stasis second draft.md`, leaving
three unique IDs and preserving the first named draft.

The final observed draft snapshot was 4,602,704 bytes, restored in 750ms
in a different process (PID 17 → 26), with no errors or unhandled
rejections during the scoped document-manager gate. The actual editor
count remained zero; this is **draft metadata/UI persistence**, not
markdown text editing or preview sanitization. The longer Monaco/preview
diagnostic above remains distinct and unproven.
