# Media element DOM compatibility

Stasis exposes distinct `HTMLMediaElement`, `HTMLAudioElement`,
`HTMLVideoElement` and `HTMLSourceElement` DOM types in document realms.
This allows framework event handling to distinguish media nodes, rather
than treating every HTML element as media or fabricating a constructor.
Elements retain reflected source and control attributes, default media
state, volume/mute and playback rate control state, event handlers, and
pending unsupported-source notification across a snapshot.

There is **no audio or video decoder or streaming transport** in this
increment. `canPlayType` reports an empty answer; playback rejects with
`NotSupportedError`; ready state remains `HAVE_NOTHING`. Explicit
selection/load of an unsupported resource completes with a
`MEDIA_ERR_SRC_NOT_SUPPORTED` error, without contacting the resource.
Video dimensions and buffered ranges remain empty. The implementation
does not imply fullscreen, decoded frame output, audio playback,
MediaSource, media streams, or complete HTML media selection behavior.
No network or media host capability is added.

This addresses a concrete earlier Mermaid Live Svelte startup failure:
the deployed runtime's event-registration path checks
`target instanceof HTMLMediaElement`. The actual app advanced past this
check and subsequently imported the editor route including a 2.8 MB
Monaco module. Successful full diagram rendering and resumption remain
separate application gates, not inferred from the media DOM tests.

Run `node --test test/media-element-resume.test.mjs` for the independent
state, type, unsupported playback, no-egress and cold-restore regression.

## URL reflection performance follow-up

A subsequent trace of the genuine Mermaid Live editor startup localized
a prolonged post-font-measurement stall to Vite's preload helper
repeatedly reading existing `link.href` values. URL reflection formerly
called the generic `base[href]` selector against the entire document on
every read. Stasis now caches its first HTML base candidate by document,
invalidating on structural mutations and base href changes even during
suppressed parser/transfer mutations. Relative resolution still uses the
live document URL, including history changes. Shadow roots and template
contents do not supply the document base.

The regression verifies reordering, href removal/addition, detached
document/adoption, shadow/template exclusion, history and document
replacement, and cold snapshot restoration. It also checks that replacing
the page's public querySelector method does not intercept this internal
browser operation.

A Vite-shaped local diagnostic (500 href reads, 600 body elements, 100
preload links) produced the same resolved URL length sum (15,450) before
and after the patch; one observed run fell from 8,076 ms to 105 ms under
concurrent cloud test load. This is a diagnostic observation, not a
controlled benchmark. With the compact native layout patch also present,
the actual deployed Mermaid boot proceeded past the font-measurement
stall into subsequent native layout and application module imports.

## Inline CSS declaration priority

After the URL reflection bottleneck was removed, the real Mermaid app
returned a concrete initialization error from its scroll-lock component:
the actual editor route calls `document.body.style.getPropertyPriority`
to preserve existing overflow and pointer-event controls. Stasis previously
implemented this API for stylesheet rules but not element inline styles.

Inline declarations now use the same declaration parser, retain important
priority separately from values, serialize it into the actual style
attribute, and implement `getPropertyPriority`, third-argument
`setProperty`, reset/removal and case-sensitive custom property names.
The regression verifies real native CSS cascade against an important
stylesheet rule before and after a cold snapshot, not just getters.

The generic Mermaid diagnostic reached its 120-captured-resource test
budget (120 successful and 74 denied resolver calls). That test harness
capacity limit is distinct from the inline API error, and this is not a
full editor/diagram feature pass.

The inline priority fix subsequently advanced the actual deployed editor
past its previous initialization failure: the original live markup
contained a Monaco editor with code role, rendered lines container and
textarea input. The separate diagram parser/render gate is still open.
The diagnostic now permits up to 256 captured same-origin module sources
for this specific app, rather than treating a test-fixture limit of 120
as an engine failure. The runtime's own source-count/size limits are
unchanged.

For the currently deployed Mermaid Live v13 assets, the opt-in strict
checkpoint probe uses the original Monaco module's public editor API
to execute keyboard input; it requires actual rendered editor lines and,
unless explicitly selecting the scoped editor-only diagnostic, actual
SVG graph nodes/labels and paths. It verifies an initial edit, persists
the live editor/model/DOM identities, and requires a different edit
after a fresh process restore. It is nonzero on an unproven feature.
The actual module URL is pinned to this deployment; if upstream
assets drift, refresh the capture and review the actual deployed editor
export before reusing it.

```sh
python3 bench/realworld/prepare.py mermaid
node bench/realworld/probe.mjs mermaid freeze
node bench/realworld/mermaid-editor-gate.mjs freeze
node bench/realworld/mermaid-editor-gate.mjs restore
# Separate scoped editor-only diagnostic (not a diagram claim):
node bench/realworld/mermaid-editor-gate.mjs freeze --editor-only
node bench/realworld/mermaid-editor-gate.mjs restore --editor-only
```

The optional native reference layout helper may be supplied via
`STASIS_REALWORLD_NATIVE_LAYOUT_HELPER` for this expensive real-app
gate. Uses are diagnostic; production portable layout remains separate.
