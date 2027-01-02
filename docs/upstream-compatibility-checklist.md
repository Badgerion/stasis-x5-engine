# Upstream-first browser compatibility milestone

Requested Jan 1, 2027 after the [heavy app diagnostics](https://github.com/Badgerion/stasis-x5-engine/pull/30). Project: Stasis only. Preserve portable live heap, JavaScript/DOM state, independent process cold resumption, bounded host access and serverless suitability. Prefer genuine maintained upstream implementations and compatible modular libraries. No website-specific feature spoofing, no Chromium dependency, no access-control bypass. Hollow integration remains deferred.

## 1. JavaScript engine
- [x] Upgrade the vendored QuickJS to a pinned, maintained upstream revision; preserve license and Stasis integration patches, record exact upstream provenance and new guest ABI/fingerprint.
- [x] Verify real resizable ArrayBuffers, typed-array fixed/tracking view behavior, transfers/detachment and standards Set methods, with upstream conformance and cold continuation.
- [x] Verify original live heap, worker state, cross-process restoration and Node/Rust host interoperability; reject incompatible prior guest images explicitly.
- [x] Run a pinned Test262 conformance selection covering the upgraded modern language features and module behavior, account for skips/failures precisely, and resolve targeted regressions.

## 2. Browser compatibility layer
- [x] Inventory reusable maintained open-source components, licenses, dependencies, portable build and snapshot suitability.
- [x] Implement missing standardized DOM interfaces and reflection based on maintained WebIDL definitions, beginning with actual VS Code meta elements; preserve native parser, realm and object identity.
- [x] Expand pinned Web Platform Test coverage for DOM, CSSOM, events, storage, networking and workers. Use meaningful runnable assertions for each area; list unsupported test prerequisites rather than passing them.
- [x] Evaluate reusable graphics, text and layout libraries with a bounded executable component proof where feasible, and document what should be adopted or rejected and why.

## 3. Heavy application execution
- [x] Refactor large-module admission/loading to avoid unnecessary transport copies and retain bounded per-module, aggregate, memory and execution limits; verify Node/Rust and restore policy.
- [x] Profile and execute the authentic deployed VS Code workbench module (26,828,547 decoded bytes in PR #30), without substituting its source; separate loading/parsing/execution timings and actual errors.
- [ ] Close real JavaScript and graphics blockers encountered in Figma using generic, correctly implemented behavior and original app code.

## 4. Real-world verification
- [x] VS Code for the Web: actual scratch/untitled editor, edit, snapshot, fresh OS process, exact prior live model/visible state and continued edit.
- [ ] Figma: actual accessible design/prototype, genuine rendered content, interaction, snapshot, fresh OS process and continued interaction. Do not count its unsupported-browser shell or a renderer constructor check.
- [ ] Google Docs: actual document rendering and edit of an explicitly authorized disposable scratch document with a legitimate session, freeze and fresh-process continued editing. No third-party document writes; if authorization is unavailable, report blocked rather than claim pass.
- [x] Rerun all previously passing actual application feature gates, targeted conformance, full JavaScript and Rust suites, memory/restore benchmarks and resource isolation on exact final merged files.

## Completion rule
Only check a box if its concrete gate is tested and documented on a compatible candidate merged to main. Partial bootstrap and shell restore are not actual application interaction. Report observed upstream access or login restrictions without mislabeling them as Stasis bugs. Preserve source capture only locally, publish sanitized harnesses, sizes/hashes and diagnostics. This is a finite milestone, not a claim of full Chromium parity.

## Stage-one verification

See [exact integrated verification](upstream-stage1-validation.md), [Test262 evidence](test262-upstream-milestone.md), [WebIDL/WPT evidence](upstream-webidl.md) and [large-module source admission](large-module-source-admission.md). The next stage retains all remaining real-world feature gates; a passed source-transport gate does not imply the full VS Code editor.

## Stage-two verification

See [exact stage-two verification](upstream-stage2-validation.md), [compiler source-position evidence](compiler-source-position-index.md) and [resumable WebSocket evidence](resumable-websocket.md). The original workbench module executes, but the separate editor/paint/cold interaction gate remains open.

## Stage-three verification

[Exact integrated stage-three verification](upstream-stage3-validation.md) passed all 308 JavaScript and 166 Rust tests, including restoration of the original 16 MiB retained-instance budget. The remaining heavy application gates are still open.

## Stage-four verification

[Exact integrated stage-four verification](upstream-stage4-validation.md) passed 335 JavaScript and 175 Rust tests, 35 prior real application/compiler gates, pinned conformance and controlled resource isolation. The [original VS Code scratch model and painted cold continuation](original-vscode-final-data-cold-stage4.md) passes on the same runtime. Figma linking passes, but actual Figma scene rendering/remaining blockers and Google Docs authorized editing remain open.
