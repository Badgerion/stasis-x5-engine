# Exact stage-four integrated verification

Frozen runtime `4f124c57c54177c3eabcf04ede012d69e4213293`. All subsequent changes are test harness and evidence only. Runtime hashes:
- guest.wasm `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`
- guest.js `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`
- workers.js `afefe5bc4c5b50789d48fc1f8212152b02fa012dfad87770d5b2fcacd6223afb`
- layout.wasm `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`

Official pinned WASI SDK35, locked Rust 1.101; native package clean before release test so the embedded guest matches the exact JS host. Independent actual app processes use the same recorded runtime and fresh snapshots.

## Verification results

**335/335 JavaScript and 175/175 native Rust tests passed**; both full commands exit zero, no failures/skips. Node full test duration 616.985s on shared development host. Cross-host raw response, real legacy WABT exceptions/memory and tables, EventSource denial and continuation, timers and original default 16 MiB cap/pool isolation verified. The previous candidates' genuine prototype poisoning, graphics-worker source excess and compiler frame capture regressions are fixed without widening ordinary source/admission caps. No false pass asserted for prior failing runs.

- **35/35 prior original application and deployed compiler gates**: [19 fast and heavy app gates](stage4-final-data-fast-and-five-prior-gates.md), [8 strict editor/worker gates](stage4-strict-final-data-app-gates.md), [3 graphics gates](upstream-stage4-final-data-graphics-gates.md), [5 genuine compiler gates](stage4-frame-document-data.md). Real model/paint/action and fresh cold process continuation; actual captured bytes, no protected material committed. One exact public anonymous SQL.js static response was recaptured after the earlier cache lacked its body; its size/ETag matched prior metadata and later exact final replay was offline.
- Pinned WPT **100/100** across 27 files; Test262 **399/400 runnable**, 8 predetermined skips, same deliberate unknown import-attribute host-policy mismatch, independent host policy pass, class48/48 and lexical56/56. See final data graphics/conformance evidence above. No new conformance failures.
- [Exact final resource checks](stage4-resource-benchmarks.md): 12 distinct Vue tenants and fresh-process restores, 24/24 pooled hits, zero fallback, 16 MiB each; real state/lease/identity checks and resource isolation pass. Shared-host timing is not an SLA or a Chromium comparison.
- [Actual original VS Code scratch gate](original-vscode-final-data-cold-stage4.md) passed. Genuine workbench script and Monaco model, exact visible tab/line and editor identity, 74,227,506-byte full image, fresh process restores in 8.683s and accepts actual second edit; original copy handler independently verified model, no cold requests or recompilation or unhandled errors. Heavy layout processing remains slow; neither production latency nor extension parity is implied.

## Remaining boundaries

[Figma](figma-original-renderer-link.md): original 49/49 scripts executed, four original public immutable companion modules served, 30,411,604-byte original renderer compiled through real Response/compileStreaming and instantiated with 820 authentic imports and 2,921 exports. Zero runtime errors in this offline boot, zero canvases. Actual scene data and provider sessions were deliberately not accessed; a legitimate read-only public scratch prototype and explicitly scoped session transport are necessary. The scoped graphics tests establish real methods but not full GLSL/design parity. Figma rendering and remaining actual compatibility blocker gate are not complete.

Google Docs actual editing remains blocked pending an explicitly authorized disposable scratch document with a legitimate session. No third-party writes or credential replay. Hollow remains untouched. This is not a complete browser parity claim.
