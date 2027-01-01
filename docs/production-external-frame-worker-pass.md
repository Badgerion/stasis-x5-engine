# External frame and classic worker script compatibility

This increment keeps authority with the host. External frame URLs and
external classic worker script URLs have independent explicit allowlists.
Neither resolver performs HTTP itself or inherits CORS/fetch/mutation
authority. A captured frame has no ambient fetch, storage, host functions,
or nested Worker access. Unsupported embedding response policies are
refused; frame messages preserve actual tuple or opaque origin without
cross-context object aliases. External classic imports run only in an
authenticated native classic-worker realm, with bounded counts and source
bytes; module imports remain subject to the original gate. Future classic
imports and external navigation use the current host authorization on
restoration.

## Integrated verification

**167 JS tests and 117 Rust tests passed**, including the new portable
Node → Rust → Node frame and classic-worker reauthorization checks.
All 18 previous scoped application feature gates still pass. Four
additional upstream feature gates pass on the same runtime:

| Gate | Real behavior |
|---|---|
| MDN external iframe | Actual original iframe URL, parent and child programs unchanged; transfer the port, cold restore pending message and send another |
| Monaco CDN worker boot | Pending native Blob worker startup, cold restore, explicitly allow one real 251,818-byte pinned upstream worker; actual ready message |
| Monaco external worker editor | Actual upstream AMD editor and worker on different origins; rendered lines, model, user-style keyboard edit and selection survive restore; another edit after resume, no second worker import |
| Sandpack bundler console | Actual public frame HTML and upstream bundler JS, initialized and registered, real console replies 1,2,3 across cold restoration |

The actual public Sandpack bundler snapshot is 2,501,100 bytes; a fresh
process restored in 218 ms, retained the original frame proxy and
registered frame ID, and did not invoke a new capture resolver. These are
observations under test load, not controlled performance claims.

## Remaining Sandpack boundaries

React docs' original outer theme/navigation gate remains a feature pass.
The bounded diagnostic uses actual scroll and the original Show Details
button; it observes the React tree, without altering application state:

```sh
node bench/realworld/next-hydration.mjs freeze --sandpack-diagnostic
node bench/realworld/sandpack-bundler-frame.mjs compile-diagnostic
```

In the integrated diagnostic the outer document selectively hydrated
from 199 to 1,214 fibers, but its nested Suspense boundaries remained
dehydrated, the six preview iframe elements still had null source URLs,
and there was no Sandpack visibility observer. The actual React docs
preview is therefore **not proven**: this blocker precedes frame loading.

Separately, the real standalone Sandpack bundler accepted its compile
protocol and reached transformer initialization, where the actual
upstream code attempts to construct a Worker inside the frame. That is
deliberately denied. Supporting a child-frame dedicated worker without
granting ambient I/O will require an explicit nested capability design.
This is not a successful application compilation claim.

Hollow is unchanged.

## Dillinger deployed editor follow-up

Dillinger's draft metadata gate still passes. The combined runtime also
mounted its actual Monaco editor (505×584 viewport) and the actual
preview, no longer stopped by the prior cross-origin worker permission:
a cold draft-manager restore requested the exact authorized public
251,818-byte Monaco worker script.

The stronger full editor/preview gate is **not proven**. In the direct
trial the actual keyboard command changed the model and rendered seven
lines, but the old preview heading remained through 30 pumps, so that
trial was stopped. A second real trial resumed the proven draft
snapshot, mounted the actual editor and fetched its real worker, then
encountered the native layout helper's bounded 64 MiB subprocess output
buffer (`ENOBUFS`) during further rendering/update work. The optional
`--editor-from-draft` gate diagnoses that path without replacing the
editor, sanitization, or application state. No output or heap limit was
increased to turn this into a pass.

The independent real upstream Monaco worker startup and cross-origin
editor gates above do pass, including editing and restoration.
