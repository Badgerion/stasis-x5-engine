# Five actual prior application gates on stage-four composite

Exact frozen runtime commit `cad35d6` (source and binary snapshot);
this is evidence for that candidate, not a claim about any later
runtime artifact. Fresh freeze and separate OS-process restore commands
from the existing original application harnesses were executed sequentially
against the previously authorized immutable local captures.
There were no cached snapshot reuses. The PATH curl refusal wrapper would
return exit 90 and log any invocation; **no curl invocation occurred**.
There was no live provider request or third-party write.

Guest SHA-256 `4c1ae1c501b54264e447c6713dcba24e4d956a0ee9fb5d0b9d62b7de597db5d8`;
guest.js `b4a7aff6dbaa9762497920bc64d65ac31ec3607014604e1f9a3911a5111b342c`;
layout.wasm `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`;
workers.js `3c13a8ff0d75f8ccdc7320d00a8d052900af9f693098a7bfa6599eb514f8a2da`.

| Actual original app gate | Result | Fresh checkpoint bytes | Independent process proof |
|---|---|---:|---|
| 2048 | FEATURE_PASS | 2,496,408 | OS PIDs 15→24; real original keyboard inputs and restored game |
| SQLite Fiddle | SQLITE_FIDDLE_REAL_QUERY_COLD_PASS | 10,783,341 | Original SQLite3 Wasm and worker shell; first real query and continued query sequence |
| Desmos | GRAPH_RENDER_PASS | 19,541,109 | PIDs 66→75; first genuine worker-computed parabola, persisted pixels/model/canvas identity, second genuine rendered line |
| JS Paint | FEATURE_PASS | 7,741,915 | PIDs 88→97; original line tool, canvas bitmap/history and continued drawing |
| Excalidraw with original fonts | EXCALIDRAW_ORIGINAL_FONT_AND_RECTANGLE_COLD_PASS | 11,469,365 | PIDs 119→128; original font loading, exact canvas/font identity and first→second real rectangle |

Desmos first paint: 2,066 actual red curve pixels and all seven sampled
curve positions hit; after cold restoration, 2,049 red and 2,262 green
curve pixels with both expressions graphable, all seven samples hit on
both, no resolver reads, blocked requests or diagnostics. Excalidraw
original font registry 230; Cascadia and seven Excalifont faces loaded;
glyph proof width 108 px / 626 painted pixels; original canvas and font
identity true; first and second scene count 1→2, pixel hash
3531376725→3661103605, no requests during restore.

Commands (all use fresh outputs in an isolated checkout, offline-only
authorized exact captures, existing original harnesses; no captured
source/third-party assets or snapshots are committed):

- `probe.mjs 2048 freeze`, `probe.mjs 2048 restore`, `report.mjs 2048`
- `sqlite-fiddle.mjs freeze`, `sqlite-fiddle.mjs restore`
- `desmos-graph.mjs freeze`, `desmos-graph.mjs restore`
- `probe.mjs paint freeze`, `probe.mjs paint restore`, `report.mjs paint`
- `probe.mjs excalidraw freeze --captured-cascadia --captured-excalifont`, same flags for restore, `excalidraw-captured-font-proof.mjs`

Results: 5/5. This is a selected subset of the prior app matrix, not a
full matrix or completion of the separate heavy-application checklist.
