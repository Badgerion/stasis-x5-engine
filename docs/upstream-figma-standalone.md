# Original Figma Prototype: upgraded standalone QuickJS diagnostic

Final standalone packaged guest: SHA256
`fcf230cb32a63ddb9311c51fb7af030e7f062678f747610ceb1b33afc12609a3`,
source/binary checkpoint `2c27e65c9fa12ee87c6d359b7e2f4818ab864321`.
The parent team's bounded capture harness loaded the exact original official
public Prototype URL from PR30, original public captured HTML and same-origin
static assets, with hash checks, no credentials, no network forwarding, and
explicit experimental software WebGL2 opt-in. No modification to any Figma
script or application state was performed.

- Original `isSupportedBrowser()` genuinely returned true; actual page
  location unchanged, not unsupported-browser redirect.
- Exact original script 35 `74302-7e27e54270311be7.min.js` (17,954,900 bytes)
  now returned OK, after 115,287 ms, where the initial upgraded guest had
  thrown SyntaxError `invalid field name`. This specifically verifies the
  original deployed bundle across the standards early-error correction.
- All 49 executable original entries attempted: 47 returned OK. Only errors
  were script 6 (original inline, `'WebSocket' is not defined`) and deferred
  script 43 `prototype_app-bcb7710ffb662574.min.js` (`not a function`).
- Final: 334 DOM nodes, **no canvas**; 236,453,888 bytes live guest Wasm
  memory. Zero guest network requests, module-resolver requests, or unhandled
  rejections. No snapshot or interaction proof, and no production throughput
  claim. These numbers are the actual observed bounded run, not a full Figma
  compatibility pass.

## Error-stack follow-up

A second fresh exact capture run added only a diagnostic pass-through wrapper
around the guest's existing classic-script evaluator. It records the same
exception name/message/stack and **rethrows the identical exception**. It
neither changes app source nor replaces browser APIs:

```js
const originalClassic = __stasisEvalClassicSource;
globalThis.__figmaClassicErrors = [];
globalThis.__stasisEvalClassicSource = function(code, filename, script, checkpoint) {
  try { return originalClassic(code, filename, script, checkpoint); }
  catch (e) {
    __figmaClassicErrors.push({ filename, name: String(e?.name),
      message: String(e?.message || e), stack: String(e?.stack || '').slice(0, 5000) });
    throw e;
  }
};
```

This second run again proved original script 35 returned OK, plus scripts
36–39, but under shared build/test contention reached its 240-second external
timebox (exit 124) before script 43. **No new script-43 stack was obtained.**
The previous complete result is still the only complete standalone run.
A follow-up combined candidate with the independent large-compiler optimization
and legitimate WebSocket implementation should reuse the pass-through
instrumentation to isolate script 43 without inventing its cause.
