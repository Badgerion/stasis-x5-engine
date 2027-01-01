# Stasis production release checklist

This checklist tracks the finite release work agreed after PR #19. The goal
is the portable resumable runtime, not to label every website Chromium
compatible. Hollow integration is expressly deferred. A gate is complete
only with code, repeatable assertions, and (for public applications) a real
interaction, fresh-process restore, and further interaction. A new missing
API is an explicit follow-up, not a silent pass.

## Proven foundation

- [x] Real JavaScript modules, asynchronous network requests, framework
  state and pending promises across Node and Rust hosts.
- [x] Live layout, DOM and CSSOM, HTML/XML parsing, native worker realms,
  storage, messages and bounded nested Wasm; the earlier feature-level
  regression matrix and actual deployed Svelte compiler pass.
- [x] Explicit external frame and classic-worker source authorization,
  actual MDN channel and Monaco external worker/editor resumption, scoped
  Sandpack console interaction. See
  [the PR #19 report](production-external-frame-worker-pass.md).

## Remaining application gates

- [ ] Dedicated workers owned by isolated external frames: native ownership,
  bounded queues/transfer, termination, source authorization, cold restore;
  actual Sandpack compile, rendered preview and subsequent edit.
- [ ] React docs: genuine selective hydration of nested Suspense, original
  iframe initialization and real interactive gallery/Sandpack preview.
- [ ] Dillinger: bounded native layout transport, actual Monaco keyboard
  editing, Markdown preview update, cold restore and additional edit.
- [ ] Mermaid Live: standards-aware media interfaces and actual editor /
  diagram workflow; do not claim media decoding without a decoder.
- [ ] JS Paint: window relationship and accurate drawing/geometry; preserve
  Excalidraw's strict painted-pixel regression.
- [ ] Modern 2048: actual gameplay and rendering (WebGL path); distinguish
  legacy 2048 from current deployment.
- [ ] OpenStreetMap: graphical tile rendering and interaction, beyond state
  and tile URL selection.
- [ ] SQLite Fiddle: actual API/function table compatibility and durable
  database interaction, beyond the passing SQL.js GUI gate.
- [ ] Vue examples and iframe REPL: real example interactions and resumption.
- [ ] JSON Editor Online: actual Astro app hydration and edit.
- [ ] Hacker News Algolia: bounded actual search and continued operation.
- [ ] Timeanddate stopwatch: actual Start/Stop and restored elapsed state.
- [ ] Backbone TodoMVC: find a working official or verified deployment
  (the previous live page referenced missing assets), then test; report
  an upstream failure separately if no valid deployment is available.

## Production engine hardening

- [x] Snapshot container bounds, exact guest/ABI/host policy checks, malformed
  page and chain rejection, tenant-isolated warm pools and capacity accounting
  (PR #20 merged, 169 JS and 119 Rust tests).
- [ ] Explicit per-session resource admission and validated host deadlines;
  distinguish cooperative guest interruption from external process limits.
- [ ] Bounded host bridges, isolation/negative tests and realistic load/snapshot
  measurements across multiple tenant sessions, including Node and Rust.
- [ ] Expand tested real-site matrix and compare actual feature behavior with
  a conventional browser where available; rerun all prior proven gates.
A focused automation/CDP adapter for Puppeteer/Playwright is a separate
follow-up to this release checklist, not a prerequisite for the runtime
feature-level gates.

## Release decision

Keep the checklist honest when a public endpoint changes or a feature is
not supported. A partial feature proof does not satisfy the stronger app
gate. Each merged increment should record exact tested behavior, remaining
limitations, and test results. No claim of production-wide browser parity,
untrusted snapshot authentication or downstream integration is implied.
