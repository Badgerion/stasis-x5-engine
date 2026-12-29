# Stasis X5 Engine

Freeze a running JavaScript runtime. Revive it in another process.

Stasis X5 is a portable runtime engine built toward one goal: cheaply serialize
a fully functioning browser runtime, so a million suspended browsers can sit
in storage consuming no active compute, and only the ones that need to act
wake up.

The mechanism: QuickJS compiled to WebAssembly, where the entire engine heap
lives in WASM linear memory. A snapshot is that linear memory, compressed,
with a versioned header. Restore is a fresh WASM instance, deterministic
host-function re-registration, host table hash verification, then overwriting
linear memory with the snapshot image. Closures, event listeners, framework
state, guest DOM, timers, and pending promises survive because they are all
guest heap objects.

## Architecture

- **Engine (`src/engine.js`)**: guest runtime lifecycle. `createEngine`,
  `eval`, `tick`, `snapshot`, `snapshotIncremental`, `restore`, `dispose`.
- **Guest bootstrap (`src/guest.js`)**: everything that must live inside
  snapshotable memory. Guest DOM v1 and a guest timer queue driven by an
  injected host clock. The host supplies exactly one primitive here,
  `__stasisNow()`.
- **Snapshot format v1 (`src/format.js`)**: magic, JSON header, brotli
  payload. Header carries format version, kind (full or incremental), host
  table version and hash, memory size, base linkage for incrementals, chain
  depth, and sha256 checksums. Incremental payload is bytewise XOR against
  the base image plus brotli, so it compresses to the changed regions.
- **Host shell (yours)**: network, cookies, files, rendering, capability
  policy. Host functions are not in the snapshot. The guest heap stores
  host-ref ids, so registration order is part of the format: the table is
  sorted by name, internal primitives first, hashed into the header, and
  restore with a different table is refused with a named error rather than
  silently binding ids to the wrong functions.
- **Browser layer (future)**: a browser built on Stasis X5 keeps perceive and
  act outside, checkpoint becomes snapshot plus interaction journal, and
  selective replay becomes the reconciliation layer for an external world
  that does not freeze. Not built yet.

## API

```js
import { createEngine, restoreEngine } from 'stasis-x5-engine';

const host = { ping: (s) => 'pong:' + s };
const engine = await createEngine({ host });        // clock injectable too
engine.eval('document.body.innerHTML = "<button id=b>Go</button>"');
engine.eval('globalThis.n = 0; document.getElementById("b").addEventListener("click", () => n++)');
const snap = engine.snapshot();                      // Buffer, format v1
engine.dispose();

const revived = await restoreEngine(snap, { host }); // fresh process works too
revived.eval('document.getElementById("b").click(); n'); // 1

const inc = revived.snapshotIncremental(snap);       // XOR diff vs base
const again = await restoreEngine([snap, inc], { host }); // chain, depth limit 16
```

Host functions cross the boundary with primitive arguments and returns
(string, number, boolean, null, undefined). Object returns cross as JSON.
Guest errors throw with the guest error name and message.

## Guest DOM v1

Everything below lives inside snapshotable memory and survives freeze and
revive: form state, custom element state, shadow trees, storage, cookies.

| Area | Status |
|---|---|
| HTML parser | Raw-text script/style, RCDATA textarea/title, void elements, optional end-tag inference (p, li, dt/dd, tr, td/th, option, optgroup, table sections, head/body), implied tbody, named and numeric entities, comments as nodes, doctype skipped, duplicate attributes first-wins, misnested end tags pop to match. No adoption-agency reconstruction, foreign content parses as generic elements. |
| Selectors | Tag, universal, id, class, attribute (all operators, i flag), descendant, child, adjacent and general sibling combinators, comma groups, :first/last/nth-child, of-type variants, :only-child, :empty, :root, :checked, :disabled, :enabled, :required, :not, :is, :where, :has basics, matches, closest. |
| Forms | Input value/checked/disabled with dirty tracking, radio groups, select/option selected and selectedIndex, textarea, form.elements, submit and reset events, requestSubmit, constraint validation (required, email, url, number range, pattern, length, custom validity), FormData construction from form. No navigation on submit: submission is recorded, the host shell decides what it means. |
| Custom elements | customElements.define/get/whenDefined/upgrade, constructor on parse and createElement, connected/disconnected/attributeChanged callbacks, observedAttributes. Late define upgrades prototype and fires callbacks; the constructor is not re-run on late upgrade. |
| Shadow DOM | attachShadow open and closed, query isolation, slot assignedNodes/assignedElements with flatten, event retargeting, composed vs non-composed propagation. Shadow trees are not cloned by cloneNode. |
| Events | Capture, target, and bubble phases, once, passive flag, stopPropagation, stopImmediatePropagation, preventDefault, Event and CustomEvent with detail, composedPath, focus/blur/focusin/focusout with activeElement, click activation behaviour for checkbox, radio, submit, and reset. |
| DOM APIs | cloneNode deep, insertAdjacentHTML/Element/Text, outerHTML, dataset, inline style with cssText and setProperty, append/prepend/before/after/replaceWith/remove, getElementsByTagName/ClassName. |
| Computed style | Inline style plus a simple stylesheet cascade subset (specificity and order, simple selectors). No layout: geometry APIs return honest zeros, not fabricated boxes. |
| MutationObserver | childList, attributes with filter and old value, characterData, subtree, microtask delivery, takeRecords, disconnect. Pending records and observers are guest heap state and survive restore. |
| TreeWalker / NodeIterator | whatToShow bitmask, filter function or object, accept/reject/skip, next/previous, parent, child, sibling navigation. |
| Range / Selection | setStart/setEnd/selectNode/selectNodeContents/collapse, commonAncestorContainer, toString, clone/extract/delete contents for whole-child ranges and single text slices. Cross-parent partial extraction throws as a documented gap. |
| Document | readyState lifecycle through open/write/close with DOMContentLoaded then load on a guest timer, title, forms/images/links/scripts collections, cookie jar with expiry and max-age, localStorage and sessionStorage guest-side. |
| Platform basics | URL and URLSearchParams subset, navigator, location and history stubs, matchMedia stub, requestAnimationFrame on the guest timer queue, queueMicrotask, btoa/atob. |

Timers: `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval` on a
guest queue. The host injects the clock and calls `engine.tick()` to fire
due timers. Pending timers and promises survive snapshot and restore.

## Measured

Phase 1 benchmark, one x86_64 Linux machine, Node v24, `npm run bench`.
Million-tab figures are projections from measured per-tab bytes, not a
million-tab run.

| State | Snapshot | Freeze | Restore | Incremental | 1M tabs projected |
|---|---|---|---|---|---|
| Small (guest DOM v1, no app state) | 250 KiB | about 140 ms | about 150 ms | 1.7 KiB | 239 GiB |
| 5 MiB page-like guest state | 2.04 MiB | about 350 ms | about 150 ms | 1.8 KiB | 1.94 TiB |

Guest DOM completeness costs snapshot size: the DOM implementation itself
lives in the heap, so the small-state snapshot grew from 98.9 KiB (v0) to
about 250 KiB (v1), while incremental snapshots stayed about 1.7 KiB. The
structural fix is a shared base image: tabs forked from one base snapshot
store only their incremental diff, so the DOM cost is paid once per base,
not once per tab. That plus dirty-page tracking is the economics roadmap.
Compression over the full 16 MiB linear memory is the freeze tax today.
Restore itself is instance creation plus memory overwrite.

Earlier experiment results (100/100 destroy/restore cycles, Preact state,
429-byte raw incremental diff, argv and host-order hazards) are in
`REPORT.md`, scripts in `examples/`.

## Security posture

Restore is code execution. A snapshot can contain authentication tokens,
personal data, and half-completed forms that never appear in serialized
HTML. Format v1 carries sha256 checksums, which detect corruption; they do
not authenticate against an attacker and they do not encrypt. The production
envelope must be authenticated encryption with per-profile keys, isolation,
expiry, and real deletion, wrapping this format. Key management is out of
scope for phase 1 and is not faked here. Corrupted snapshots and host table
mismatches are refused with named errors today.

Freezing the runtime does not freeze the internet. A seat held before
snapshot may be released while suspended. Reconciliation on resume is a
separate layer and remains required.

## Status and roadmap

Phase 1 engine core and guest DOM v1 are built and tested: API, format v1,
incremental chains, guest timers, host table verification, cross-process
restore, and the DOM surface in the table above. `npm test` runs 19 tests,
including 100 snapshot/restore cycles, Preact state across restore, and
per-area DOM tests with restore checks.

Unproven, in order:

1. Dirty-page tracking and shared base images, so freeze stops paying
   full-memory compression and the DOM cost is shared across tabs.
2. Real site bundles. QuickJS performance and compatibility on production
   bundles is untested.
3. ARM restore. Theory is favorable, wasm32 memory image is little-endian
   with offset pointers, but no ARM machine has run it. No portability claim
   until tested.
4. Layout. Geometry is honest zeros today; a layout engine is its own phase.
5. Authenticated encryption envelope with key management, expiry, deletion.
6. Browser integration: snapshot plus journal as checkpoint, replay as
   reconciliation.

Apache 2.0.
