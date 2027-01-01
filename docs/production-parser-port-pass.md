# Parser, transferable MessagePorts and Monaco verification

This increment retains the existing isolation policy and remains entirely
within the Stasis engine. It is not a claim of full browser parity.

- Native inert HTML parsing and bounded XML parsing with real documents,
  namespace handling and sanitizer-compatible traversal. Actual DOMPurify
  3.5.1 removes unsafe content and continues sanitizing after cold
  restoration. See [DOMParser](dom-parser.md).
- Native transferable MessagePorts with isolated realm ownership, bounded
  queues, atomic transfer validation, GC and teardown. Both direct worker
  and opaque sandboxed srcdoc frame transfers are verified. See
  [message channels](message-channels.md).
- Page and worker UTF-8/UTF-16 codec support, including partial streaming
  data across snapshots, and CSS small/large/dynamic viewport units.

The integrated runtime passed all **160 JavaScript and 114 Rust tests**,
including Node → Rust → Node transferred-worker-port interoperability.
The expanded public feature gates also passed:

| Gate | Scope |
|---|---|
| MDN multimessage | Original parent and child scripts, transferred port, queued and new messages across cold restore; explicit opaque srcdoc mapping |
| Monaco 0.55.1 | Actual upstream AMD loader and worker, real rendered lines, model, selection, keyboard command and second edit after fresh-process restore |
| Dillinger | Actual draft creation, rename and save across restore; deployed editor mount and preview proven separately, full editing blocked by cross-origin worker import |
| Next docs | Actual hydration, theme and client navigation |
| OSM, Lit TodoMVC, jQuery UI, SQL.js | Existing map control, task list, datepicker and local database gates |
| W3 ARIA tabs, React/Vue/Svelte TodoMVC, Calculator.net, Excalidraw, Desmos | Existing actual feature interactions and cold restoration |
| MDN Worker, MDN IndexedDB, MDN Breakout | Existing worker, storage and canvas gates |

The integrated upstream Monaco fixture retained the actual editor, model
and DOM node identities, selection, and rendered line content. The
11,012,402-byte snapshot restored in a separate process in 539 ms.
The actual MDN transferred-port gate cold restored in 464 ms. Timings are
observations under test load, not controlled performance claims.

Dillinger's strict editor/preview probe reached the real 505×584 editor
with actual view lines but failed because its same-origin Blob worker
uses classic `importScripts` to load a cross-origin pinned CDN script.
Stasis rejects that import under its existing worker origin policy. No
origin restriction was weakened to label the application working. An
explicit, host-authorized cross-origin worker-script policy, and general
iframe navigation, remain separate compatibility work.
