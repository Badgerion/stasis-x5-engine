# Real-site resumption smoke test

Opt-in, public, read-only integration tests for Stasis. Populate or reuse a local cache of live HTML,
script, and CSS resources; run the shipped guest; perform actual feature
actions; freeze the heap; restore it in a different OS process without
rerunning the boot scripts; perform a new action. A pass requires the app's
state to be visible after restore and change in response to the new action.

```sh
sh bench/realworld/run.sh w3 todo todo-vue todo-svelte react vue svelte hn calc excalidraw desmos stopwatch
# To reuse the exact captured inputs rather than downloading again:
STASIS_REALWORLD_REUSE_CACHE=1 sh bench/realworld/run.sh w3 todo
```

The local output directory `realworld-results/` contains downloaded public
sources, snapshots, manifests and outcome JSON. It must not be committed.
No credentials, authenticated requests, or external mutations are used.
The module resolver is restricted to the page's own HTTPS origin;
static script/CSS extraction permits specific known asset CDNs only.
No implicit redirects or cross-origin runtime transport. Third-party analytics
are intentionally omitted. Use disposable machines for third-party scripts.
Sites change over time; remove or move the local output directory for a fresh capture. This is a constrained smoke-test shell, not a complete
browser, and cannot establish pixel parity. Tests for Excalidraw, Desmos,
Svelte playground and stopwatch intentionally remain NOT_PROVEN until a real
feature-level action and assertion are implemented.

For repeatable, no-network application regression tests, run
`node --test test/framework-resume.test.mjs`. These use pinned actual production
React, Vue and Svelte distributions with local fixture UI/response data rather
than changing public website resources.
