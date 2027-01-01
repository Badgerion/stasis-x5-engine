# Original deployed VS Code Web stress gate: blocked before workbench startup

Pinned released Stasis runtime: `432d76b4d34da168bb4d0eec30b007ce0a6c8ac0`. Fresh public anonymous `https://vscode.dev/` GET on 2027-01-01 at 20:30 UTC, HTTP 200, VS Code Web 1.151.1 stable asset commit `5333c1dd678257d8b3d71cbd683e0923ad2d3d0d`, document server header commit `28b25b307199f5254a68b7f74279e71598d5d147`. No account, private repository, local file, external write, or remote connection involved. The public browser page's CSP forbids framing; this experiment loads it as a top-level document and does not bypass a site access restriction. Published evidence contains only sizes/hashes and test harness, not copied original third-party source bytes.

| Exact original public resource | Wire bytes | Decoded bytes | Decoded SHA256 |
| --- | ---: | ---: | --- |
| HTML | 343230 | 343230 | `66c2b390f5ab48c495322268b0046ae743b97ab6af20deb249603f751f5fafed` |
| workbench.web.main.internal.js | 7024470 | **26828547** | `397bb01437179c43f3bf930eb158c07cb38877afe9a42014a0a0ecccd19a0d4d` |
| workbench.web.main.internal.css | 289194 | 2373234 | `1adff738b69c9b309172c09af4c67006a816ea6e1c1ea84308d80f1f43f61bd4` |
| nls.messages.js | 453207 | 1729311 | `7f11f9d63106a887b17f6b7d6022bf54bde9029a52d88d516b459569388da3b3` |

Reproduce with exact historical public captures (the helper refuses changed contents, so a future deployment may require a separately identified new capture):

```sh
python3 bench/realworld/vscode-capture.py
node --max-old-space-size=768 bench/realworld/vscode-heavy.mjs released
node --max-old-space-size=768 bench/realworld/vscode-heavy.mjs large-source-diagnostic
```

Exact original HTML, stylesheet, original inline/module and NLS script sequence; one empty `src` is not executable. Original module resolver only serves the one explicit public immutable workbench URL, no ambient network. Native packaged portable layout, cooperative 30ms host clock, 512MiB hard guest admission ceiling. No app source changes or fabricated editor. The capture script enforces compressed/decoded caps and exact hashes.

## Released behavior: FAIL

Fresh process, engine creation 447ms, HTML+CSS native hydration 1,020ms, original scripts172ms, one tick2ms. Inline scripts 0,1,2 and NLS script4 completed; index3 original VS Code bootstrap failed `cannot read property 'split' of undefined`. The page really contains `<meta name="vscode:versionInfo" content="stable;1.151.1;5333...">`, but Stasis generic HTML element lacks the `HTMLMetaElement.content` IDL reflection. Original module script6 attempted import of the authentic 26,828,547-byte ESM source and failed `invalid module source`. Node `src/wasm-engine.js:moduleResolverHostEntry` and Rust `crates/stasis-x5-engine/src/parse.rs:module_resolver_host_entry` impose 8MiB source cap; decoded bundle 3.20× that bound. End state: 33 initial markup nodes, no `.monaco-workbench`, no `.monaco-editor`, no bootstrap object, zero runtime network calls, zero unhandled rejections, guest memory 20,447,232 bytes. No meaningful editor interaction/cold continuation available.

## Exact admitted-source diagnosis: another independent guest boundary

The diagnostic uses only the exact known public module URL and sha256 as explicitly authorized trusted host callback, not the normal helper; source cap32MiB file, unchanged 64MiB host bridge and 512MiB guest admission. It transferred the original source successfully into guest, only to fail `Module registry capacity exceeded`: `assets/guest.js:__stasisPutModuleSource` also imposes 8Mi UTF-16 characters per module, 64Mi aggregate characters and 1024 entries. HTML hydrate806ms, original scripts885ms, memory122,159,104 bytes (approximately +102MB over default solely from transporting the large string). Actual meta reflection probe confirms all three original vscode metadata elements have `content` attr with lengths55,75,1623 but `typeof element.content === 'undefined'`. No workbench.

A second local, reversible diagnostic changed only the exact workbench URL's per-module guest admission from8Mi to32Mi chars, leaving aggregate count/characters, host bridge and 512MiB guest hard ceiling intact (not a release change). HTML+CSS829ms, then entered original page scripts and resolved the 26,828,547-byte module. More than60s later the same synchronous script call had not returned; stopped manually after roughly70s rather than assert unbounded progress. No completion, parser success, app workbench, interaction, or checkpoint. The diagnostic was reverted, and the released engine source is unchanged. This indicates a large monolithic module transport/parse/evaluation bottleneck, not an exact parser error. The next engineering work is an opt-in policy with bounded source admission and memory accounting across host+guest, efficient source transport/parse profiling, plus generic standard metadata reflection. Merely raising caps does not make VS Code work. No further dependencies or external network requests tested.
