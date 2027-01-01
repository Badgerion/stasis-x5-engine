# Upstream compatibility stage 1: five real compiler/source regression gates

These are fresh, independent public-application runs using the exact frozen stage 1 portable package, not replayed application state or Chromium. The existing benchmark entry points ran unchanged, one workload at a time, on an independent copy of the integrated runtime. Only exact public input captures were copied from the separately prepared source cache. Input manifests' absolute local HTML filenames were rebased to their byte-identical copied inputs; original script code, styles, response bytes, worker sources and host capture policy remained unchanged. No previous snapshot, output, or application-state checkpoint was copied. Cold stages restored snapshots made by the corresponding fresh freeze stage, in genuinely separate OS processes.

Exact packaged runtime hashes before and after:
- `assets/guest.wasm`: `9656dc99b3b57ca2537c6c176ef8826058175468af0f23d42b5796b1619c871b`
- `assets/guest.js`: `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`
- `assets/layout.wasm`: `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`

All five existing feature gates passed. These are functional, not throughput or clean-start benchmark guarantees; expensive initial compilation used shared compute and recovered explicitly bounded microtask errors where noted. No actual application source, snapshot or captured third-party resources are redistributed here.

| Actual application gate | Full checkpoint bytes | Restore time | Verified new action |
|---|---:|---:|---|
| Vue examples Counter REPL | 9,616,948 | 5,530 ms | 0→1, cold count 1, actual click→2 |
| Deployed Svelte Playground compiler/editor | 23,907,785 | 5,255 ms | cold click 1→2, actual edit world→restored, recompiled, fresh click0→1 |
| Standalone upstream Sandpack/Babel/HMR | 22,041,694 | 3,867 ms | cold pending + new clicks→3, actual HMR, new click0→1 |
| Original React documentation gallery source in upstream Sandpack | 26,298,425 | 8,186 ms | 1→2, cold count2, actual Next→3 |
| Original deployed React.dev Next parent-driven Sandpack gallery | 45,667,284 | 8,688 ms | 1→2, cold count2, original Next→3 |

## Vue examples Counter

```sh
python3 bench/realworld/prepare.py vue
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/vue-examples.mjs freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/vue-examples.mjs restore
```

Original Vue examples page, genuine parent REPL compiler and its own generated 11,886-character srcdoc; exact Vue 3.5.48 public runtime 582,946 bytes, SHA-256 `419f5bd93b10010763a6f2333c2b1bf52a294c80642b79b4abc140cfe8ac62ea`. Parent original editor mounted and selected Counter. Actual preview rendered `0 Count`, real Count click changed the existing DOM text to `1 Count`. Fresh PID10→23 retained editor, frame element, message proxy and actual inner button identities before further action. New real click changed DOM to `2 Count`. The two known optional es-module-shims capture denials remain explicit; no cold module/network requests or unhandled rejections. Result `VUE_EXAMPLES_COUNTER_COLD_PASS`. Full checkpoint SHA-256 `ef35dc700b2ab6c696808b8f3a231b0272b8504c434ac345d92c57da291de926`.

## Original deployed Svelte Playground compiler/editor

```sh
python3 bench/realworld/prepare.py svelte
export STASIS_REALWORLD_COOPERATIVE_CLOCK_MS=30 STASIS_REALWORLD_REUSE_CACHE=1
STASIS_SVELTE_COMPILE=1 STASIS_SVELTE_EARLY_CHECKPOINT=1 node bench/realworld/probe.mjs svelte freeze
node bench/realworld/svelte-compiled.mjs freeze
node bench/realworld/svelte-compiled.mjs restore
```

Fresh original bootstrap executed all seven original scripts successfully, no bootstrap step errors, checkpoint 6,603,490 bytes SHA-256 `aa8fef6377728d15582ec39b8678689c8f4e0976edbdd628f3af61b94c1b4684`. Genuine Svelte 5.64.0 tarball (818,976 bytes) and deployed Wasm-bindgen parser (549,039 bytes) were fetched/captured using the existing explicit anonymous policy. Actual original compiler/bundler produced `Hello world!` at turn45. Real preview click incremented count0→1. Full exact checkpoint SHA-256 `a4b36401484c0b129f4c1e1b80ccaf10026d4399433437cce376e535fcd2c0e3`. PID18→29 restored the same original rendered preview and button identity, retained count1 then actual click→2. Actual CodeMirror source edit changed the original model from world to restored; the deployed compiler produced `Hello restored!` and input restored at turn43, and the new actual button advanced count0→1. No substituted compiler or authored preview. Initial and recompile each recovered one bounded microtask-checkpoint error; recompile issued one allowed public version lookup (200, 307 bytes). Result `DEPLOYED_COMPILED_PREVIEW_PASS`.

## Actual standalone upstream Sandpack/Babel/HMR

```sh
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/sandpack-bundler-frame.mjs compile-freeze
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/sandpack-bundler-frame.mjs compile-restore
```

This gate runs actual upstream frame/compiler/Babel workers and captured dependency responses with a small standalone authored program, not the original React article (which is independently verified below). Real Babel worker main script 2,567,270 bytes SHA-256 `aaecdc5f4045ca68440c08674b66599e764560f07ba5c1bc209606fa08e95749`. Real compiler finished in 30 turns, actual heading Sandpack initial and button click count1. One pending protocol-driven click was retained in the checkpoint. Full SHA-256 `caced1b991520c2f5f318787d9c95fb320d18dfc2b66c350fe93155614b16c06`. Fresh process preserved the exact original proxy/button identities, retained prior click state and delivered pending + new real clicks to count3. Subsequent real HMR recompile in 20 turns rendered Sandpack restored and new click count1. Sixteen initial recovered bounded microtask errors, no cold/HMR errors or new resolver calls. Result `SANDPACK_FULL_COMPILE_COLD_PASS`.

## Original React documentation gallery source in real Sandpack

```sh
python3 bench/realworld/prepare.py react
node bench/realworld/original-react-gallery.mjs freeze
node bench/realworld/original-react-gallery.mjs restore
```

Actual original React.dev article second working gallery App.js SHA-256 `7d837ea6b1e8f53befd73370bef8a216f8181e4643972c26574d6c066e7459b6`, data.js SHA-256 `9273d60c2c6ec91c66d82a396cfe41d381b23fe22b581f3ff4076ac233d33f5d`; unchanged original template and real compiler/package captures (React and ReactDOM 19.3.0-canary-f1f7ed2a-20260904). Genuine compile protocol start/status/console/state/done/success with no compile errors; original Homenaje a la Neurocirugía 1/12 rendered at turn25. Real Next advanced Floralis Genérica 2/12. Full SHA-256 `fdd3eec061541e125f4fde987bec49862c21e4da99c8922080f606d24754511a`. Fresh PID6→16 retained exact original frame proxy/button identities and count2; real Next rendered Eternal Presence 3/12. Sixteen recovered bounded startup errors, no cold checkpoint errors or new resolver calls. Result `ORIGINAL_GALLERY_COLD_PASS`. This is the original application source compiled in standalone Sandpack, not outer article hydration.

## Actual original Next parent-driven gallery

```sh
python3 bench/realworld/prepare.py react
export STASIS_REALWORLD_COOPERATIVE_CLOCK=1 STASIS_REALWORLD_REUSE_CACHE=1
node bench/realworld/react-gallery.mjs freeze
node bench/realworld/react-gallery.mjs restore
```

The genuine deployed Next parent application hydrated its outer article, actual expand/hydration behavior initiated the original Sandpack preview, and the parent sent its own compile message on selected channel894923. No host-authored compile message or substitute React application. The selected original preview frame requested six captured public package resources (including ReactDOM 2,439,987 bytes), compiled and rendered the actual original working gallery Homenaje 1/12 at compiler turn18. Actual Next advanced to Floralis 2/12. Full checkpoint SHA-256 `5499c2cf04685e92f8bea821e9c832e13bd384864aac314dbfcf420bbc9da870`. PID6→23 cold restore retained exact frame proxy/button identity and prior count2 before the real Next action advanced to Eternal Presence 3/12. No cold module, network or frame resolver calls, checkpoint errors, or app logs/rejections. Thirty-two recovered bounded initial checkpoints remain visible in the initial logs, and optional unrelated routes/examples were not granted arbitrary access. Result `REACT_DOCS_REAL_GALLERY_COLD_PASS`. Both phases used the packaged portable native Wasm layout provider, not the prior optional native helper.

No Hollow changes and no full app/browser parity claims. These finite real-application resumption gates complement the upstream language, WPT and native regression suites.
