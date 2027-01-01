# Deployed JSON Editor Online

The actual anonymous public application at https://jsoneditoronline.org/
uses Astro islands, React and Svelte/CodeMirror editor components. No vendor
application source was replaced or patched. Its original snapshot probe
now runs every captured Astro script; the remaining real bootstrap failures
were observable platform differences:

- The Svelte menu used the standard HTMLMediaElement constructor in its
  event path. The media DOM compatibility increment supplies real element
  identities without claiming browser media decoding.
- The React configuration hook creates a BroadcastChannel. A bounded
  same-realm channel synchronizes real configuration messages; the guest
  does not acquire cross-instance or host I/O authority.
- The genuine JSONPath module uses ES UnicodeSets regex literals with
  ordinary punctuation outside brackets. The native regex parser fix
  corrects class-only validation; all 23 UnicodeSets literals among the
  actual module's 114 regex tokens compile, rather than the two baseline
  syntax failures.
- The deployed react-cool-dimensions hook checks ResizeObserverEntry, and
  the editor's own CodeMirror scroll handling checks instanceof Window.
  The runtime now provides real observer-entry/size identities backed by
  native geometry and the realm's actual Window identity.

## Actual application gate

Capture and run separate fresh processes:

    python3 bench/realworld/prepare.py json
    node bench/realworld/json-editor.mjs freeze
    node bench/realworld/json-editor.mjs restore

The gate includes only anonymous same-origin GET capture/module access;
it denies server mutation and unrelated third-party ad scripts. The
left/right editor APIs are advertised by the deployed app itself in its
developer console. The test initializes content through that published
editor API, then exercises the actual rendered UI:

1. Mount all four original Astro islands and both genuine editors.
2. Select the original left panel's tree-mode toolbar button.
3. Set real content to {stasisFlag:false,stasisCount:1}.
4. Dispatch normal mouse events to the rendered boolean toggle and
   assert that the actual editor model changes to true.
5. Snapshot and start a separate process: without reevaluating the
   application or ticking first, confirm the same editor and DOM object
   references and the exact retained content.
6. Repeat the UI action, and assert the actual model changes to false.
   The number field remains 1.

The standalone portable-layout build passed both phases on the actual
January 1, 2027 deployment. Snapshot: 15,328,480 bytes; fresh-process
restore: 6,054 ms under concurrent load (not a controlled benchmark);
32 public source resources were consumed during initial execution, zero
additional module loads or network calls during restore. A read-only
independent snapshot audit confirmed the original editor/node identity,
the saved JSON content, no console messages and no unhandled rejections.

Captured module identities (source bytes not redistributed):

| Original deployed module | Bytes | SHA-256 |
| --- | ---: | --- |
| App.zJ9aNLvl.js | 23,494 | 4c46b3d3849ffb50acfab89f9f103cfc40840becffb4e4efadc0e65dcbe5033f |
| JSONEditorPanel.ByymnvTc.js | 56,192 | 6c0438bbf8bafd8c2af07dc2c3542d53d77257b854101eaf95a2811c54d36ce2 |
| JSONEditorComponent.CYdjzmLZ.js | 642,785 | 9e883eeef34702e75bcbdc14511f27715cb03c766ba84b18d024207957fc566d |

This is a real scoped JSON tree-edit and resume proof, not full site
parity, browser-wide BroadcastChannel support, cloud account/file
integration, media decoding, or a rendering-performance guarantee.
