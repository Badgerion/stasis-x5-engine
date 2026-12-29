# Stasis Engine

Freeze a running JavaScript runtime. Revive it in another process.

Stasis is a portable runtime engine built toward one goal: cheaply serialize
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
  snapshotable memory. Guest DOM v0 and a guest timer queue driven by an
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
- **Browser layer (future)**: a browser built on Stasis keeps perceive and
  act outside, checkpoint becomes snapshot plus interaction journal, and
  selective replay becomes the reconciliation layer for an external world
  that does not freeze. Not built yet.

## API

```js
import { createEngine, restoreEngine } from 'stasis-engine';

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

## Guest DOM v0

Inside snapshotable memory: document, element and text nodes,
`createElement`, `appendChild`/`insertBefore`/`removeChild`, `textContent`,
attributes, `id`, `className`, `classList`, `addEventListener` with bubbling
and `stopPropagation`, `click()`, `getElementById`, `querySelector(All)` for
tag, `#id`, `.class`, compounds, descendant combinator and comma groups, and
`innerHTML` get/set with a minimal parser (elements, quoted, unquoted and
boolean attributes, text, comments skipped, void tags, self-closing, five
common entities).

Honest subset: no child/sibling/attribute selectors, no layout or computed
style, no raw-text script/style parsing, no optional end-tag inference, no
form semantics, no shadow DOM, no custom elements yet. Preact with hooks
runs on it and its state survives restore, tested.

Timers: `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval` on a
guest queue. The host injects the clock and calls `engine.tick()` to fire
due timers. Pending timers and promises survive snapshot and restore.

## Measured

Phase 1 benchmark, one x86_64 Linux machine, Node v24, `npm run bench`.
Million-tab figures are projections from measured per-tab bytes, not a
million-tab run.

| State | Snapshot | Freeze | Restore | Incremental | 1M tabs projected |
|---|---|---|---|---|---|
| Small (guest DOM, no app state) | 98.9 KiB | about 120 ms | about 140 ms | 1.7 KiB | 94 GiB |
| 5 MiB page-like guest state | 1.93 MiB | about 335 ms | about 130 ms | 1.9 KiB | 1.84 TiB |

Compression over the full 16 MiB linear memory is the current tax, in both
freeze and incremental paths. Dirty-page tracking is the fix and is on the
roadmap. Restore itself is instance creation plus memory overwrite.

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

Phase 1 engine core is built and tested: API, format v1, incremental chains,
guest DOM v0, guest timers, host table verification, cross-process restore.
`npm test` runs the suite, including 100 snapshot/restore cycles and Preact
state across restore.

Unproven, in order:

1. ARM restore. Theory is favorable, wasm32 memory image is little-endian
   with offset pointers, but no ARM machine has run it. No portability claim
   until tested.
2. Real site bundles. QuickJS performance and compatibility on production
   bundles is untested.
3. Guest DOM completeness. Layout, forms, shadow DOM, custom elements,
   richer selectors and parsing.
4. Dirty-page tracking, so freeze and incremental stop paying full-memory
   compression.
5. Authenticated encryption envelope with key management, expiry, deletion.
6. Browser integration: snapshot plus journal as checkpoint, replay as
   reconciliation.

Apache 2.0.
