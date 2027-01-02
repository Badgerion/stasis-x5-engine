# Bounded live DOM query performance

On original VS Code stage3 startup, a genuine untitled editor and rendered
first edit were achieved only after an interrupted guest tick. The cold
process restored exact editor state and identity but a second real model
edit failed to repaint; see the separate stage3 scratch diagnostic.
The slow original tick's profile contained large volumes of guest
QuickJS property allocations and calls under `js_array_every` as well as
native CSS matching. Source inspection showed a class membership query
reconstructed the full `classList` object and closures for every
candidate per length/index access. In addition to excessive creation,
repeating the entire descendant query on every indexed live collection
read caused quadratic traversal. A real DOM traversal benchmark
reproduces the problem independently of the application.

The generic change is source commit
`495edcdfbede46e7115ce1b5bd55aff600a5fcdc`, guest JS SHA-256
`4b2e260342ac2b61758191600e753ae727e55d431b3321ab5aa86e780ec0943e`.
Baseline stage3 guest JS SHA-256
`0ce900eed3fcc1acee6cb92b485ccf9b5a5d5ae4e5d2bee6fb11bd1244c8c76c`.
Guest wasm, native layout wasm, crypto and worker assets unchanged.

- Class queries match the actual null-namespace class data with ASCII
  whitespace (and ASCII folding for quirks-mode class collection queries).
  Native CSS class selector checks do not construct or invoke overridden
  application classList objects. The existing classList object is now
  SameObject via a WeakMap, reads current data, and retains cold identity.
- HTMLCollection query results are cached, without changing public live
  semantics, in a realm-local LRU (64 entries and 32,768 total cached
  node references across the entire realm, stronger than a per-document
  bound). Larger results are not retained. All structure/attribute
  mutations clear the cache before layout, observer or custom reactions;
  invalidation applies even under parser suppression, across owner
  document adoption, namespace changes, declarative shadow detach, and
  native document replacement. Static NodeList semantics unchanged.
- No application source change, no timer/deadline or memory limit change,
  no stylesheet or geometry approximation, no new host/network authority.

## Measured verification

Run the identical script on the exact baseline and candidate:
`node bench/realworld/live-collection-profile.mjs 256` and
`node bench/realworld/live-collection-profile.mjs 512`. The script uses
actual live class and tag collections, length/index/item and iterator
reads, and actual selector matching. One observed run per cell under
shared local CPU activity:

| DOM nodes | Baseline | Candidate | Exact result |
| ---: | ---: | ---: | --- |
| 256 | 5984 ms | 15 ms | 128 selected, sum 16384, all 256 |
| 512 | 18256 ms | 69 ms | 256 selected, sum 65536, all 512 |

Guest linear memory was 16,777,216 bytes on all four runs. These are
workload-specific observed speedups, not general browser benchmarks.

29/29 package tests passed on the exact candidate:
`node --test test/dom-collections-resume.test.mjs test/namespace-attributes-resume.test.mjs test/dom.test.mjs test/browser-compat.test.mjs`.
Added tests verify classList SameObject across new OS process, overridden
classList method not invoked by native query, ASCII class distinctions,
null vs namespaced attributes, Attr.value, live cache eviction/caps,
detached document adopt/reinsert, static node retention, native transfer,
quirks behavior and postrestore mutation correctness. Existing live
identity and sandboxed iframe tests continue to pass.

All 29 subtests in the same nine unchanged official WPT collection files
listed in upstream-live-collections.md passed on this exact candidate,
using pinned WPT `2aa891eb3024f058cba64dd21b947b49320ecafd`, official
testharness, zero skipped. This is not broader DOMTokenList parity or
full CSS engine parity.
