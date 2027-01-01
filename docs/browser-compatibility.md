# Browser compatibility and script resources

Stasis executes real framework JavaScript in its resumable QuickJS heap rather than reconstructing framework state. Its DOM is still a deliberately bounded browser model, not Chromium or a rendering/compositor implementation.

## APIs

- Main-document `defaultView`, `location`, `URL`, `documentURI`, `domain` (read from the actual configured URL), `scrollingElement` and same-origin history updates.
- `EventTarget`, UI/keyboard/mouse/focus/input events, DOMException, inline event-handler content attributes (compiled in the isolated guest), and form control `defaultChecked` reflection. Handler registration, listener closures and history state survive snapshots. Synthetic input events remain untrusted. An embedder simulates a browser user-edit by calling the underlying input value setter then dispatching an input event; React may install a tracker around the element's public setter.
- Distinct HTML iframe/script/link/image element interfaces. Iframe identity is present but child browsing contexts are not created; contentWindow/contentDocument truthfully return null. Images have DOM identity and URL reflection, not decoded pixels.
- SVG element and SVG anchor identity, animated anchor href/target, namespace-aware selectors and attributes, className's live SVGAnimatedString baseVal/animVal, and HTML fragment parsing of common SVG tags/attributes. SVG animation and rasterization are not implemented.
- Document importNode/adoptNode and structural node equality; template fragments and cloned SVG nodes preserve owner-document identity and namespaces.

## Dynamic scripts

`loadNativeDocument` and fragment parsing do not execute script tags implicitly. The embedder still chooses the initial script set and order via `runScripts(entries, documentUrl)`. Initial parser scripts and scripts parsed through innerHTML remain inert on insertion.

A newly DOM-created script with supported JS type executes once when connected. Inline classic scripts execute in the guest; external classic scripts are scheduled on the guest timer queue; module scripts use native import and the guest module registry. The script's currentScript and native evaluation filename are set to the actual source URL, allowing relative dynamic import() from classic callbacks after restore. Queued work and load/error listeners survive full snapshots. Reattachment does not execute a started script again.

External JS can only be supplied through the explicit, trusted host module-source resolver or pre-registered sources; there is no implicit socket access. The resolver must enforce authorization, origins, redirects, MIME policy, and size limits. The current resolver cannot validate SRI metadata, so external script elements specifying an integrity attribute fail closed rather than silently bypassing verification. For DOM-created stylesheet links, the same explicit URL-text resolver can provide actual CSS. A guest timer waits to obtain the source, installs it in the native layout stylesheet cache, invalidates geometry, and then emits load; denied sources or unsupported integrity emit error. Pending loading, listeners and source text survive a snapshot. The embedder must authorize CSS URLs and validate their resource type. The guest does not claim complete nested @import resolution for dynamically obtained CSS or image/font decoding. Workers, nested frames, CSP, and parser-blocking/async/defer ordering parity remain outside this increment. Dynamic module fallback to an unsupported older native guest is only for legacy testing; the release guest uses native named classic evaluation.

## Validation

`test/browser-compat.test.mjs` verifies DOM identity, inline click handler cancellation/restore, real URL/domain state, SVG class/namespace/import behavior, dynamic script queue, host refusal, SRI refusal, inert fragment scripts, and relative classic-script dynamic imports after restore, and actual dynamic stylesheet application after restore.

Production React, Vue and Svelte must also pass the framework-resume regressions: actual framework-managed reactive state changes from count 2 to 3 after OS-process restart, pending network callbacks complete, element identity and native geometry update. Public website checks use separate explicit read-only resource policies; loading a page or preserving markup alone is not evidence of functional resumption.

## Legacy regular-expression capture state

The browser guest restores Annex-B RegExp constructor statics that are absent in baseline QuickJS: `RegExp.$1`–`$9`, `lastMatch`, `lastParen`, `input`, contexts and aliases. A wrapper calls the actual native `RegExp.prototype.exec` once, reads its captures only after successful matches, and preserves the last successful result when a match fails. No match behavior is fabricated or site-specific. The state is in the guest heap and resumes across snapshots.

This is needed by deployed graphics libraries such as roughjs that tokenize SVG paths using `String.match()` followed by `RegExp.$1.length`; without it, actual Excalidraw element rendering fails even though its shape data and canvas objects survive. The public-site probe confirmed the corrected guest rendered changed bitmap content after pointer interactions.

## Inert HTML documents

`document.implementation.createHTMLDocument(title)` builds a separate inert
HTML document with its own doctype, head, body, base URL, node ownership and
event path. Its defaultView is null. Creating, importing, cloning, adopting,
and editing nodes in that document do not execute scripts or start stylesheet
fetches; adopting into the active document preserves node identity and
reassigns ownership. Parser-inserted scripts stay inert. Actual resource
requests remain subject to the host resolver and live-document checks.
Detached document and node ownership state survive cold restoration.

The real [jQuery UI Datepicker](https://jqueryui.com/resources/demos/datepicker/default.html)
now passes the existing expanded feature gate: actual jQuery 3.7.1 and UI
1.14.2 initialize, select a date, freeze in one OS process, restore the same
selection in another, and select a different date in the following month.
The deterministic test used 01/05/1970 and 02/11/1970; no script errors,
rejections or step errors. Snapshot 1,908,830 bytes, restore 141 ms in one
local observation. JS Paint and OpenStreetMap progress beyond their jQuery
startup errors but have subsequent independent browser API gaps. This is
not full site parity or a complete DOM Level 2 implementation.

## Scoped selectors and top-level window relationships

The selector matcher carries the actual scoping root through compound,
child/descendant and sibling selectors, along with simple selector-list
pseudos. `:scope > [data-region-item]` selects real direct children
of the calling element, not unrelated descendants. Element `matches()`
and `closest()` retain the original element as their scoping root;
document queries use the document element. DocumentFragment and shadow
roots can act as virtual anchors without exposing nodes beyond their
own tree. This extends the selector subset, not all Selectors Level 4.

The top-level page now has accurate window relationships:
`parent === window`, `top === window` and `frameElement === null`.
These aliases are installed only in the main guest during bootstrap;
an isolated child has its own data-message parent/top proxy, with no
parent DOM access. The native frame bootstrap continues to own that
realm's relationships.

The earlier Excalidraw regression when enabling the aliases was real:
its responsive toolbar repeatedly tried to collapse items because its
`:scope > [data-region-item]` query returned nothing and consequently
never populated its actual size cache. Chromium-compatible scoped
matching fixes the underlying DOM behavior rather than altering the
application or making its top-level context appear to be an iframe.

The actual deployed Excalidraw rectangle gate passed again with all
three real top-level aliases enabled, on the compact native layout
implementation. Its scene grew from zero to one rectangle, and the
bitmap hash changed from 1096359365 to 1159367205; the 7,822,750-byte
snapshot restored in a fresh process with exactly the latter hash and
then painted a second rectangle (hash 687001334, scene count two).
There were no script, step, or promise-rejection errors. The observed
2,538ms restore under concurrent test load used the optional native
helper built from the same layout sources; this is a feature-level
proof, not a performance benchmark. The regression also has focused
selector and isolated-frame identity tests.

JS Paint's unmodified public modules initially stopped at undefined
`frameElement` and `parent`. With the real aliases, 52 of 53 captured
scripts ran; the actual application mounted its sixteen tools, main
canvas, untitled document and New history. The remaining synchronous
startup error then moved to the real zoom initialization
(`set_magnification` in its functions.js, line 413), which calls
`Element.scrollBy({left,top,behavior:'instant'})`. Element relative
scrolling now uses the existing native geometry-derived clamping and
preserves scroll offsets and child bounding rectangles through
restoration. Smooth scroll animation is not implemented.

The app's default circular Pencil brushes use WebGL even for some
small masks: its real pass-through/constant-color shaders rasterize
triangles and line strips, then copy the framebuffer to a 2D canvas.
A software one-pixel Line-tool workflow is a separate, smaller real
interaction; it does not prove the WebGL brush or full graphics parity.

The real deployed JS Paint software Line workflow now passes on the
same compact native layout sources and with the relative-scroll fix:
all 53 captured upstream scripts completed successfully. The test
dismissed one genuine WebGL-unavailable dialog via the app's OK button,
selected the actual Line toolbar control, and dispatched pointer
down/move/up through the real interaction surface at its native canvas
coordinates. On a 683×384 white canvas, the first segment painted 37
black pixels and added one real Line history node; its bitmap hash
changed from 1758328773 to 1984731660. The 7,380,795-byte snapshot
restored in a different process at 2,550ms (single observation under
test load) with the exact original canvas object, geometry, history
and hash. A second distinct stroke added another 37 black pixels,
changed the hash to 1354814853 and advanced history to two; both
sampled segment pixels were black. No script, step or unhandled
rejection errors were present.

This is a **software Line interaction pass**. The app explicitly
reported unsupported WebGL, and asynchronous startup/brush-preview
timers are left pending, not discarded or counted as settled. The
generic five-tick boot probe performed over 116 consecutive native
relayouts in its first checkpoint on this capture; this gate instead
acts when the original app module and initialized document are ready,
as the actual Line handler is synchronous. Full Pencil/WebGL rendering,
startup resource efficiency and other JS Paint tools remain separate
work. Reproduce with `sh bench/realworld/run-expanded.sh paint`
using an expanded timeout appropriate to actual capture/layout load;
the observed proof used the optional same-source native layout helper.
