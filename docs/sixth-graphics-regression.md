# Exact sixth candidate prior graphics regression

Runtime tested: `6281787c58f2e50ee2022917a960e8dd4d9f7936`.
The original application sources and previously authorized cached
public captures were copied into an independent checkout. Only the
absolute local HTML filename in each capture manifest was adjusted.
No prior guest snapshot was copied. No vendor/app source, runtime
asset, configuration, or graphics provider was substituted. No
experimental WebGL context was enabled. All three gates used the
candidate's exact packaged portable layout provider (including the
trace wrapper for Paint and Excalidraw), not an external native helper.

Exact runtime artifact SHA256:

- guest.wasm: `cad6b7fe08d884344b5e7e36cd697f674db83e78ed19d21ff3f09a38ccc0c91b`
- layout.wasm: `6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278`

Original public capture SHA256:

| Application | HTML | Script-entry graph (canonical JSON) |
| --- | --- | --- |
| JS Paint | 7eb622da9f6c3580bbeb4e1bc287bf6b57763b0fb3b7d121c9bab1a671d6dd15 | abb298465e5c4fdf68455b9dabd1513532c7d5d7ba8e4b28b7ecce83043b0bcb |
| Excalidraw | 564e606c31c34fb032bf8797d2a5b3775f8cfeb955d49d2218ac42941fc6eff6 | 5f61dbd9c145b180dcff1863c47c8d29f980112d0a33ff94ad4861e679ac263d |
| Breakout | 745f6ebbf12160f4593b85b78606a76d654336383e7c8fd7fb68ac5c0cc64081 | inline in HTML |

JS Paint's six stylesheet entries canonical JSON SHA256:
`ffbb36b189b33e288547442098cf17e05de0751e880618f4b69dc4079c2449a6`.
Excalidraw's stylesheet canonical JSON SHA256:
`a35412eeb4629b0e847482235f810c1b5344f95abac38c5f1f4cf8ec4d9bf289`.
The cached module inventories (filename-to-content SHA256 canonical
JSON maps) were unchanged before/after the gates: JS Paint 60
(`6704587425d7ce13e1f24e9beb1d1a295b1e0ec1bcbec2747e793abc8bcad837`);
Excalidraw 4
(`5ee8db260c8ac30ebd36009ffb032c835093c7d21ebe1470bb48c055fefe859c`).
No new module files were captured; restore made zero module reads.

## Breakout: FEATURE_PASS

Original public `https://breakout.enclavegames.com/lesson10.html`.
Separate process IDs 10 and 18. Original held Right keyboard event
and recurring game animation continued in the restored real context:
ball before freeze (248,282), after continued frames (252,278),
after opposite Left movement (256,274). Paddle 202.5 before input,
223.5 at freeze, exact 223.5 restored, 237.5 after two more held-Right
frames, 223.5 after Left. Score 0 and lives 3 were preserved. The
480×320 actual framebuffer kept 24,012 painted pixels. Bitmap hashes
2600025901 → 3825650861, exact restored 3825650861 → 2681581869 →
4287142189 after subsequent actual game movement. Same Canvas2D
context identity and no pending network request. Snapshot 1,722,992
bytes; freeze 2,277 ms, restore 2,547 ms.

## JS Paint software Line: FEATURE_PASS

Original `https://jspaint.app/`, all 53 original scripts completed.
The user-like click dismissed an actual unsupported-WebGL warning,
selected the original one-pixel Line tool, and delivered original
pointer events. First 37 black pixels, second fresh-process action
74 black pixels. 683×384 framebuffer and real original canvas
identity, exact restored geometry and pixel hash (1758328773 →
1984731660, exact restore 1984731660 → 1354814853).
The original Line history advanced New → Line → Line; both exact
sample pixels were black at the end. No script/step errors or rejected
promises in either phase. Separate PIDs 6 and 15, snapshot 7,780,659
bytes, freeze 4,648 ms, restore 6,805 ms. Actual pointer actions took
37,648 ms and 14,221 ms under concurrent load. This is the software
Line gate, not the default WebGL-dependent circular Pencil gate.

## Excalidraw original rectangle drawing: FEATURE_PASS, font caveat

Original `https://excalidraw.com/`. All six original scripts completed.
The original Rectangle toolbar click and actual pointer gestures
created two independent rectangles. Saved real scene count 0 → 1,
exact fresh-process restoration of 1, then 2 after the subsequent
original toolbar/pointer interaction. Actual 1,024,000 painted pixels,
bitmap hash 1096359365 → 4017316742, exact restored 4017316742 →
3183156262. Original DOM reference identity passed. Both phases had
zero script and step errors. The only font rejection observed in each
phase had the same original stack (the snapshot precedes draining the
rejection log, so this is not necessarily a new second exception).
Separate PIDs 6 and 16, snapshot 8,225,130 bytes, freeze 14,877 ms,
restore 4,426 ms. Original pointer actions took 32,966 ms and 45,665 ms
under concurrent load. This is actual painted-shape continuation, not
full font or browser parity.

### Concrete font blocker

A separate read-only forwarding diagnostic, not used to pass the
rectangle gate, traced the original constructor and rethrew the
actual exception. The first original attempt is family `Cascadia`,
descriptors `{display:"swap",style:"normal",weight:"400"}`, CSS source:

```css
url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/CascadiaCode/CascadiaCode-Regular.woff2) format('woff2'),
url(https://excalidraw.com/fonts/CascadiaCode/CascadiaCode-Regular.woff2) format('woff2'),
url(https://esm.sh/@excalidraw/excalidraw/dist/prod/fonts/CascadiaCode/CascadiaCode-Regular.woff2) format('woff2')
```

The actual candidate constructor rejects CSS formatted URL lists
before fetching or parsing WOFF2 bytes. It currently requires a
single bare, same-origin HTTPS URL. No font bytes were in the cached
application capture. The original other families/Unicode subsets
include Comic Shanns and Excalifont, and the error-free font-loading
gate requires separately verified authorized fallback handling and
actual supported font parsing, not simply accepting a constructor
or fabricating a loaded face.

Reproduce with the exact checkout and locally supplied prior public
capture manifest, HTML and cached same-origin module files:

```sh
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/canvas-breakout.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/canvas-breakout.mjs restore
node bench/realworld/probe.mjs paint freeze
node bench/realworld/probe.mjs paint restore
node bench/realworld/report.mjs paint
node bench/realworld/probe.mjs excalidraw freeze
node bench/realworld/probe.mjs excalidraw restore
node bench/realworld/report.mjs excalidraw
node bench/realworld/excalidraw-font-request.mjs
```

The actual original source files, local snapshots and runtime logs
remain ignored local artifacts. No source substitutions or public
telemetry calls are needed for these functional gates.
