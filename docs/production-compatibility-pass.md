# Production compatibility increment

Follow-up to [the expanded application screen](expanded-application-verification.md).
This increment is **not** a claim of browser-wide compatibility or a
production security certification. It fixes concrete issues surfaced by
actual public applications; Hollow is outside its scope.

## Implemented and verified

| Checklist area | Result |
|---|---|
| Detached HTML documents | Actual jQuery UI Datepicker selects 01/05/1970, cold restores that date, and selects 02/11/1970 in the following month. The deterministic test clock is the Unix epoch. Separate inert documents, node ownership, base URLs and event/resource isolation have regression coverage. |
| CSSOM and native layout | Actual Lit TodoMVC adds one item, restores original state, checks it, and adds a second item. Adopted stylesheets produce real native 24px font-size, 60px left padding and 550×99 geometry, retained before/after restoration. |
| Nested Wasm | Actual SQL.js GUI opens its own SQLite Wasm database in a worker; UI executes a local CREATE/INSERT/SELECT yielding 20, preserves database and editor through cold restore, inserts 22 in a second result tab and returns SUM 42. The host opts in to a bounded 32 MiB per-instance memory policy; 16 MiB remains the default, with overall admission/reservation limits and restore policy checks. Same-instance funcref function tables are real interpreter-backed objects. |
| Script lifecycle and hydration | Classic script cleanup checkpoints maintain correct currentScript and job bounds; legacy navigationStart measurements use the real document time origin; live attribute node collections support framework hydration. The prior Next/Turbopack currentScript invariant and missing navigationStart mark errors are gone, but actual Next editor/gallery functionality is not proven. |

All three new end-to-end feature passes were rerun against the final
integrated guest, not just their individual development branches. In that
single run, under concurrent test load:

| App | Snapshot bytes | Fresh-process restore |
|---|---:|---:|
| jQuery UI | 1,973,786 | 611 ms |
| Lit | 1,398,808 | 1,248 ms |
| SQL.js | 6,955,037 | 623 ms |
| Excalidraw (regression gate) | 8,689,569 | 1,588 ms |

These are observations, not controlled benchmarks. A SQL.js snapshot is
compressed; its resident outer heap is much larger than that snapshot.
The database and app execute inside the guest, not in a host SQLite service.

## Regression gate and deferred change

The integrated candidate initially regressed the real Excalidraw drawing
gate (React maximum-update-depth error). The same fresh captured site drew
a rectangle on detached-document-only and CSSOM-only builds. Lifecycle-only
reproduced the failure. Removing the new top-level window relationship
aliases (parent/top/frameElement) restored the actual drawing gate on the
same assets. Those secondary aliases are **deferred**, rather than merging a
regression or substituting fake top-level semantics. The final integrated
candidate drew a rectangle, restored the exact 1,024,000-pixel bitmap and
scene model, then drew a second rectangle (pixel hash
238452965 to 1428209253). Existing opaque-frame proxy semantics remain.

## Remaining real blockers

- Modern 2048's actual bundle loads past its CSSOM failures, but the canvas
  does not establish gameplay. The WebGL/WebGL2 path remains unsupported.
- JS Paint and OpenStreetMap get past jQuery initialization; accurate
  top-level window relationships and remaining layout APIs, and a real
  MessageChannel respectively, are still needed. Do not claim drawing/map
  passes for these.
- SQLite Fiddle gets past worker-environment detection and fetches its actual
  1.47 MB nested Wasm module; its wrapper checks exported function arity
  metadata, not yet exposed correctly by the nested Wasm JS wrapper.
- Next.js hydration is improved but Dillinger still reaches its reload/error
  view; React's actual gallery is not mounted in the bounded probe. The
  Astro bootstrap failure in JSON Editor Online and Hacker News script
  timeout need further investigation. No fake browser globals or arbitrary
  performance marks are used to label them working.
- Further secure isolation, full cross-origin iframe navigation, rendering
  completeness and load/snapshot budget testing remain production work.

Reproduce new gates with `sh bench/realworld/run-expanded.sh jquery lit sqljs`,
previous drawing/SPA gates with `sh bench/realworld/run.sh excalidraw w3 todo
todo-vue todo-svelte calc desmos`, and the unit/interop suites with
`npm test` and `cargo test --release --locked`.
