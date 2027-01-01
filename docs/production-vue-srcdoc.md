# Generated Vue REPL preview: explicitly scoped srcdoc capture

The currently deployed Vue examples no longer include the old
`#todomvc` hash. The original upstream example map contains
`#counter`, a real reactive counter with a Count button; an invalid
hash is redirected by the original app to hello-world. The benchmark
targets the genuine current entry point:

```sh
python3 bench/realworld/prepare.py vue
node bench/realworld/vue-examples.mjs freeze
node bench/realworld/vue-examples.mjs restore
```

The REPL embeds its own Vue SFC compiler and produces an actual
sandboxed iframe with generated srcdoc HTML, a native import map, and
a message protocol for evaluating compiled module scripts. Its sandbox
requests both allow-scripts and allow-same-origin. Existing default
Stasis behavior intentionally denies same-origin srcdoc rather than
exposing a cross-realm DOM alias.

## Scoped capability

`inlineFrameCaptureHostEntry(parentDocumentUrl, capture)` authorizes
public captured module and stylesheet bytes for one exact HTTPS
embedding document. The mirrored Rust helper is
`inline_frame_capture_host_entry`. The module table is bounded
to 32 entries and 8 MiB of serialized source, within the existing
native frame data capture capacity; stylesheet capture remains
bounded to 512 KiB. It does not grant ambient fetch, credentials,
host callbacks, or access to the parent's JavaScript or DOM.

With explicit `allowSameOriginAsIsolated` and matching sandbox
attribute, the requested same-origin srcdoc is deliberately an
**opaque** isolated realm. Its document URL is about:srcdoc and
its base URI inherits the exact embedding page, permitting native
import map resolution and dynamically inserted module scripts.
The default without that explicit entry remains denied. Each new
capture is counted against the frame navigation capacity, and the
existing frame must still pass owner/connected checks.

The actual Vue REPL's own load handler also attempts
`iframe.contentDocument.documentElement.className = theme`; without
a documentElement it reloads the preview repeatedly. The optional
`allowParentRootClass` flag requires explicit same-origin-as-isolated
approval and the sandbox's allow-same-origin token. It exposes only
a stable, write-only root class facade. A bounded, owner-checked
data-only queued control packet changes the *real isolated document
root* in the receiving realm. There is no readable DOM, general
DOM object alias, class getter, document method or child state
access. Normal postMessage packets are wrapped independently, so
author-supplied control-shaped messages remain ordinary messages.
A stale facade cannot alter another realm or send arbitrary code.

Regression tests use a module larger than the old 512 KiB ordinary
frame capture cap and a pending dynamic import across a cold
snapshot. A second test verifies the real root class changes after
restore, ordinary messages cannot forge the control packet, and
read/stale/oversized writes do not gain additional privileges.

## Actual capture scope

The original Vue site produced its real parent editor and
11,886-character srcdoc with the exact Vue 3.5.48 browser ESM
import-map entry. The public captured runtime was 582,946 bytes,
SHA-256
`419f5bd93b10010763a6f2333c2b1bf52a294c80642b79b4abc140cfe8ac62ea`.
The benchmark uses the actual upstream modules and native import
map support. The optional es-module-shims polyfill transport is
not authorized: the genuine frame reports this one uncaptured
script; no fake load or substitute vendor code is supplied.
Separate full polyfill compatibility is not claimed.

## Verified real cold resume

With compact native layout and the base-candidate cache integrated,
the genuine deployed Counter example passed:

- The unchanged Vue documentation shell, embedded SFC compiler,
  and original REPL editor generated the one actual srcdoc preview.
  Its original application assigned the runtime import map and
  submitted its compiled modules through the real frame messages.
- The original preview rendered
  `<div id="app" data-v-app="">0 <button>Count</button></div>`.
  A real click on Count changed the actual rendered text node and
  DOM to 1. The theme-class facade prevented the original load handler
  from endlessly reloading the iframe.
- The 8,193,928-byte snapshot restored in a fresh OS process
  in 3,099 ms. The original parent editor container, frame element,
  frame message proxy and actual inner Count button remained identical.
  The prior rendered value 1 was retained, and a further genuine click
  changed the actual child preview to 2.
- No new module requests, network requests or unhandled rejections
  in the restore. Exactly one original optional es-module-shims
  capture denial is retained in the log; no other application errors
  were observed within this Counter interaction.
- The result is `VUE_EXAMPLES_COUNTER_COLD_PASS`, with an explicit
  40 ms per cooperative browser task host clock, preserving the
  epoch across the snapshot. These are observations for the captured
  app and host policy, not general performance claims.

The scoped test completes before the separate CodeMirror editor
timer at approximately one second. Longer prior diagnostics reached
its call to document.elementFromPoint (independently addressed by
the geometry hit-testing work). This is a genuine Vue preview
compile, reactive state and cold interaction pass, not proof of
every editor function, every Vue example, general same-origin DOM
aliasing or the optional module-shims fallback.
