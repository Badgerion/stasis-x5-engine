# Original React documentation gallery in upstream Sandpack

## Real source and capture compatibility

The React documentation article
`https://react.dev/learn/state-a-components-memory` intentionally shows
a broken non-reactive gallery first. The second example, “Adding a state
variable”, is the actual working gallery using `useState(0)`. The original
App and data source are preserved in the article's public
`__NEXT_DATA__.props.pageProps.content` payload. The real published
Sandpack template chunk `199.cb13f8cd80e90961.js` supplies the default
entrypoint, package.json, HTML and CSS prelude. The strict source gate
extracts those original strings and the second gallery's own style
source; no substitute application or state logic is supplied.

The deployed template pins React and ReactDOM
`19.3.0-canary-f1f7ed2a-20260904`. The original upstream Sandpack
compiler used its real Babel worker, the public dependency CDN's actual
MessagePack manifest and five actual package responses:

| Package | Captured body bytes |
|---|---:|
| react-dom | 2,439,987 |
| react | 55,929 |
| scheduler | 21,786 |
| core-js | 771,845 |
| react-refresh | 18,954 |

The ReactDOM package exceeded the previous individual 1 MiB limit for
captured anonymous frame data. The Node and Rust exact response capture
validators and isolated guest decoder now allow up to 4 MiB per decoded
response, matching the existing ordinary network response cap.
Aggregate encoded body lengths are checked before response decoding or
output copies; existing 8 MiB exact serialized data, 16 MiB combined
worker/data and 32 MiB guest aggregate/read budgets, exact URLs, 200 GET
and public/credential-independent CORS remain enforced. No ambient
frame network, credential access, additional origin authority, or
unbounded resource cap was introduced. JS large body and cold replay
regression and Rust exact body/aggregate admission tests passed.

## Strict original-source standalone upstream compile gate

Run the existing public article capture, then the gate:

```sh
python3 bench/realworld/prepare.py react
node bench/realworld/original-react-gallery.mjs freeze
node bench/realworld/original-react-gallery.mjs restore
```

The gate uses bounded actual public GET captures on the original script,
worker, dependency URLs (cache files may be reused). Captured web source,
package bodies and snapshots are not committed. The original working
gallery is submitted to the genuine upstream Sandpack frame through its
public compile message, preserving the original JSX, template and data.
This differs from the autonomous real Next/Sandpack parent startup gate,
and does not claim the complete outer article has mounted this preview.
It is not the earlier synthetic dependency-free compile fixture: actual
React/ReactDOM and application source execute in the isolated real frame.

Tested on merged main `74d1ae07ef0fd394a102053083c4b1863b302a9c`
with the 4 MiB frame response changes and packaged default portable
runtime. Extracted original App.js SHA-256:
`7d837ea6b1e8f53befd73370bef8a216f8181e4643972c26574d6c066e7459b6`;
data.js:
`9273d60c2c6ec91c66d82a396cfe41d381b23fe22b581f3ff4076ac233d33f5d`.
The real compiler requested the six approved dependency captures.
At cooperative turn 25 it rendered the actual first sculpture,
Homenaje a la Neurocirugía by Marta Colvin Andrade, `(1 of 12)`.
Real upstream protocol returned start/status/state/done/success;
`compilatonError:false` and no compiler error logs.
A real Next button click immediately advanced to Floralis Genérica by
Eduardo Catalano, `(2 of 12)`. The resulting full snapshot was
26,743,849 bytes (PID 14). A separate OS process (PID 23) restored
in 10,143 ms, retaining the exact same frame proxy, button object,
heading and reactive count before any new task. An actual click on the
retained button immediately advanced to Eternal Presence by John
Woodrow Wilson, `(3 of 12)`. No new frame resolver calls or dependency
requests occurred in the restored process.
Both freeze and restore exited successfully.

First compilation encountered 16 recovered bounded microtask-checkpoint
errors; no additional checkpoint error occurred after cold restore.
This is a completed functional original-source/real-compiler workflow,
not an idle-machine timing claim, zero-error certification, visual
image download check, all article examples or full browser parity.

## Full deployed Next parent-driven gallery gate

The actual React documentation parent application also completed the
entire workflow independently. This is not the standalone protocol
replay above: the original Next.js hydration and Sandpack client,
via the actual second example's expand control and visibility-driven
frame startup, sent its own original compile messages. No host-authored
compile message was sent. The actual selected registered channel
440183 requested all six captured dependency URLs and carried the
original `/src/App.js` with `useState(0)`, original data/styles,
entrypoint, HTML and React canary package manifest.

```sh
python3 bench/realworld/prepare.py react
export STASIS_REALWORLD_COOPERATIVE_CLOCK=1
export STASIS_REALWORLD_REUSE_CACHE=1
# Optional trusted same-source native helper for this heavy article:
# STASIS_REALWORLD_NATIVE_LAYOUT_HELPER=/path/to/native-layout-json
# STASIS_REALWORLD_LAYOUT_TIMEOUT_MS=120000
node bench/realworld/react-gallery.mjs freeze
node bench/realworld/react-gallery.mjs restore
```

Run on the same merged main and frame response compatibility patch
above, with the native layout helper built directly from the candidate's
same native CSS/parser/layout sources (only standalone host wiring differs).
The explicit 30 ms cooperative host clock retains its epoch across
restore. The bounded gate authorizes full worker/package resources
for the first two actual frame navigations and startup-only resources
for the other unrelated article examples; it does not claim all
examples compile concurrently. The exact public captured frame and
dependency sources are supplied, not an unrestricted frame HTTP client.

The outer article hydrated; the real second gallery's iframe initialized
at turn seven. The actual parent-driven compiler's selected frame
rendered Homenaje a la Neurocirugía by Marta Colvin Andrade and
`(1 of 12)` at compiler turn 18. An actual Next click changed that
frame's React state to Floralis Genérica by Eduardo Catalano, `(2 of 12)`.
The original parent article, iframe, proxy and button objects and the
working child runtime were frozen in one 51,915,222-byte full snapshot
(PID 14), SHA-256
`55965aba399f162be98596560aa3cb16c104259cb37d8b856e7b5d66442e59f9`.

A separately launched OS process (PID 2) restored the whole page in
16,831 ms. The retained original SSR iframe, original parent message
proxy, original parent expand button and actual child Next button
identity checks were all true. The exact Floralis heading, count
`(2 of 12)` and six original dependency requests remained unchanged
before the next action. An actual click on the retained child Next
button advanced the React component to Eternal Presence by
John Woodrow Wilson, `(3 of 12)`, with the same live button and
unchanged dependency request list. Zero new frame resolver calls,
outer network/module requests, outer console errors, unhandled
rejections or cold checkpoint errors were observed. Result:
`REACT_DOCS_REAL_GALLERY_COLD_PASS`.

The heavy concurrent initial compile recovered 32 bounded
microtask-checkpoint-limit errors; initial outer console logs and
unhandled rejections were empty. This establishes an original
parent-driven React/Sandpack working-gallery compile and subsequent
cold interaction, not a whole-site/other examples, editor-recompile,
upstream image-pixel or idle-machine timing certification.
