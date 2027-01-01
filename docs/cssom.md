# CSSOM and adopted stylesheet resumption

The guest owns stylesheet objects, rule objects, declaration maps,
constructable sheets and adopted lists. Rule deletion, insertion, selector
and declaration edits, disabling and replacement invalidate native layout.
No synthetic DOM element or guest-side geometry is used for CSSOM. Live
structured transfer carries a per-owner CSS override and per-root ordered
adopted sheets; Rust and the packaged native layout Wasm resolve them through
the same cascade. The original DOM stylesheet text remains unchanged by
rule-list operations, and edited link sheets with the same href remain
separate.

`document.styleSheets`, `style.sheet`, `link.sheet`, shadow
`styleSheets`, constructable `CSSStyleSheet`, `replaceSync` and
`replace`, `cssRules`, `insertRule`/`deleteRule`, rule declaration
mutation (including priority), grouping rules, and observable adopted lists
are supported within the native CSS rendering subset. A shared constructed
sheet can be adopted into multiple same-document roots, updates all its
adopters, and retains its identity through snapshots. Inert template
styles do not enter the native cascade. Linked rules are readable only from
the known same-origin cache; responses do not currently carry verified CSS
CORS origin-clean metadata. Cross-origin styles can still be resolved by
the host for native layout without exposing rules to scripts.

`CSS.escape` follows CSSOM identifier escaping; `CSS.supports` is
conservative and reports a bounded set of supported declaration grammars
rather than reporting every property or dynamic viewport unit as supported.
Full CSSOM property validation, all rule-specific interfaces, complete
MediaList and conditional syntax, CSS nesting mutation interfaces,
constructable-sheet asynchronous parser timing, complete CSS selector and
renderer parity, font loading and paint/compositor features remain out of
scope. Constructable-sheet imports are not executed.

The Lit workload also exposed real custom-element construction, event and
traversal requirements: late upgrades run the derived constructor (including
private field initialization) on the pre-parsed element itself, listeners
may implement `handleEvent`, and TreeWalker follows its explicitly assigned
current node even inside a detached template. Native margin collapse now
walks the effective composed children instead of indexing into a light-DOM
list that may not contain the shadow child.

## Verification

```sh
node --test test/cssom-resume.test.mjs
cargo test --release --locked --test cssom_resume --test live_layout
sh bench/realworld/run-expanded.sh lit play2048
```

The actual deployed Lit TodoMVC app passed a fresh-process feature gate:
the first item was created via its input, the exact visible state and CSSOM
style measurements survived restore, and the original checkbox interaction
and another input added the second item. Native measurements for the
app's input were 24px font-size, 60px left padding and a 550x99 bounding
box; ten sheet adoptions existed before and twelve after the second item.
There were no script errors, step errors or unhandled rejections. The
final observed snapshot was 1,373,781 bytes, with 571ms cold restoration
while other tests were running (not a throughput benchmark).
The native Rust host's equivalent adopted-sheet and owner-rule mutation
test also passed.

The current modern 2048 site reaches its actual UI and canvas bootstrap
without the earlier CSSStyleSheet/insertRule/CSS errors, or other observed
script/tick/rejection errors. Its 6.29 MB snapshot restored, but the Pixi
canvas remains opacity-zero and both WebGL context types are unavailable;
no visible game-board feature pass is claimed. Optional analytics assets
remain host-policy excluded. The historical 2048 implementation remains
separate evidence.
