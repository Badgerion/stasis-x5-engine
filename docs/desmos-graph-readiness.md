# Real Desmos graph rendering and resumption

The actual deployed graphing calculator already supports rendering through
Stasis's software Canvas 2D and dedicated math worker. The previous
expression-model probe stopped too soon: a stored LaTeX expression is not
a computed graph. The worker must receive its change set, perform the math,
publish its result and let the original application render it. Each explicit
host tick services a bounded amount of work. The probe now waits, up to a
bounded 36 checkpoints, on actual graph readiness rather than a fixed three
ticks or direct calls to app-private rendering functions.

## Feature gate

Run a fresh capture and both independent OS-process phases:

```sh
sh bench/realworld/run.sh desmos
# or use an exact previously captured public asset set:
STASIS_REALWORLD_REUSE_CACHE=1 sh bench/realworld/run.sh desmos
```

The probe uses only the original calculator's public setExpression API. It
never constructs the curve itself. First it waits for the actual initial
grid, then selects a distinct red color for `y=x^2` and waits for:

- the app's own expressionAnalysis to report graphable, error-free evaluation;
- more than 100 rendered red pixels;
- at least six of seven pixels near mathematically expected parabola points,
  using the real graphpaperBounds math coordinate system and canvas dimensions;
- a changed full RGBA bitmap checksum.

The real calculator, canvas and 2D context identities are retained. After
snapshotting and restarting in a separate OS process, the proof requires the
exact same model, graph bounds, bitmap checksum and sample hits before
advancing the clock, processing a worker message or resolving source.
Then the public API adds `y=x+1` in green and the probe waits for the
same actual evaluator and rendering criteria for the second equation, with
the original red parabola still present.

The tested deployment produced:

| Stage | Bitmap checksum | Red pixels | Green pixels |
| --- | ---: | ---: | ---: |
| Initial graph grid | 544794517 | 0 | 0 |
| Original red parabola | 2896695567 | 2,066 | 0 |
| Cold resumption, before another tick | 2896695567 | 2,066 | 0 |
| Both actual equations, after a new action | 607881684 | 2,049 | 2,262 |

All seven geometrically predicted sample points for each curve passed. The
20.39 MB snapshot restored in about 1.1 seconds with zero source resolutions.
The app's asynchronous evaluator took 15 cooperative ticks for the first
expression and seven after restoration. Timing is machine-dependent; the
probe validates readiness rather than prescribing these counts.

This is a **graph rendering and cold-resumption feature pass**, not a claim
of exact Chromium pixel rasterization, comprehensive math coverage,
3D/WebGL, input gestures, account access, or analytics parity. The original
application had one analytics initialization rejection in the captured
build; the cold graph interaction had none. Public asset capture is opt-in,
unauthenticated HTTPS; source resolution reads only already captured files
and runtime HTTP requests are denied. No downloaded site assets, snapshots
or PNGs are distributed.
