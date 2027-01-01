# Stage two: large-source execution and resumable WebSockets

Exact runtime checkpoint `c04f6659020b2e6433976808f199a564bb792e12`.
This release adds upstream-inspired declaration/closure lookup indexes, bounded sparse source-position checkpoints (no debug stripping), and policy-bound WebSocket operations. Evidence/checklist changes do not modify runtime files.

- Guest SHA256 `17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061`
- Guest.js SHA256 `06981e31050aba73d336702b484437f5d2581d1f123b2e3bca8244ec2934e5b4`
- Layout SHA256 `59ee8f73efe2202e3babca09b6d746d59688ea42c2e0e3c2eaf6296f95ae9dab`
- WebSocket asset SHA256 `8d469e3bea922410b508cf241befaf276d4c9e59357cfdf175876f908223397d`

**289/289 JS** tests, **162/162 Rust** tests passed on this exact integrated runtime (Node concurrency 3, Rust test-threads2, SHA-pinned guest). Initial Rust run was discarded after an embedded-image mismatch; inspected the actual test binary and found the old guest from a shared Cargo target reused across checkouts. Package-only clean, recompile and exact optimized Wasm-byte embedding check verified the subsequent clean full pass. This was a test-build cache error, not an app gate pass. Repeat Rust tests with clean package artifacts when switching guest checkouts.

Actual optimized guest focused Test262 56/56 lexical + 10/10 modules + 8/8 TLA passed, same explicit 3/4 import-attribute host boundary; dedicated host policy passes. Exact UTF-8/line/column and cold stack tests preserved source semantics. See [source-position evidence](compiler-source-position-index.md).

Authentic deployed VS Code for the Web 26,828,547 decoded bytes (known original hash recorded in source diagnostics) compiled in **40.251s** on this exact integrated candidate; all six original executable scripts completed and genuine workbench mounted (478 nodes). Prior original execution on the initial indexed compiler took 239.053s. Two additional exact observed public static modules executed with pinned hashes/real APIs. The original editor/paint/cold continuation remains a separate gate, blocked on further browser behavior and startup scheduling. No network forwarding/auth/telemetry was added.

WebSocket: genuine local actual TCP/RFC6455 connection held by trusted host across fresh Stasis guest processes, real messages and binary payloads and no replay of leased operation, explicit disconnect when host transport is lost. Native Node/Rust interoperability and targeted WebSocket tests plus full integration suite all verified. No live Figma sockets or account traffic were forwarded. Original Figma capability and scripts progressed; remaining actual render/interaction is explicitly unproven.

[Stage-one actual complete prior matrix](upstream-stage1-regression.md) and [original compiler gates](upstream-stage1-compiler-regressions.md) passed on the exact stage-one runtime. [Stage-one resource comparison](stage1-resource-comparison.md) verifies bounded policy and twelve actual Vue fixture tenants, not production SLA. Rerun relevant actual gates on final milestone runtime before final release box.
