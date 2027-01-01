# Backbone TodoMVC cold continuation

The public source-page endpoint `https://todomvc.com/examples/backbone/`
returned its HTML, but six node_modules resources returned HTTP 404:
Backbone, jQuery, Underscore, TodoMVC base JS and both CSS files. This is
an upstream deployment issue, not an engine failure. The same official
site serves a complete built version at
`https://todomvc.com/examples/backbone/dist/`. This gate captures that
original deployment directly, without replacing dependencies, source
scripts, or application logic. All 12 original executable scripts and
both captured stylesheets were available (166,969 total captured resource
bytes). Third-party Google Analytics is intentionally not fetched; its
specific denied-script console message is retained and asserted unchanged.

The actual router initially failed in Backbone.history.start(): without
the native onhashchange property it entered an obsolete iframe fallback.
Stasis now supports same-document fragment changes through location.hash,
same-document location.assign/replace, and actual fragment-link click
activation, emitting a deferred HashChangeEvent with the prior and new
URLs. Silent host URL setup and history.pushState/replaceState do not
emit this event; fragment navigation never triggers external I/O. The
separate regression preserves pending events and handler registrations
across restore. This is not full navigation, session-history traversal,
scroll-to-fragment, URL parser or iframe parity.

## Reproduce

```sh
python3 bench/realworld/prepare.py backbone-dist
node bench/realworld/backbone-todo.mjs freeze
node bench/realworld/backbone-todo.mjs restore
```

The strict default packaged portable engine gate ran the original
Backbone/jQuery application. A native input value and Enter events
created the first rendered todo and real Backbone model. Clicking the
actual Active route link produced the URL fragment `#/active`, the
selected filter and visible incomplete item. Cold restore preserved
the exact collection, model, view, row and input object references,
the checkbox/model state, rendered count, filter, and URL before any
event-loop turn. A click on the actual checkbox marked the model and
row completed, removed it from the Active view and changed the
remaining-count text to zero. Real Completed/All link clicks changed
the original Backbone router and visibility. A second Enter input
created a second model and row, leaving the first completed and second
incomplete; the remaining count returned to one. No unexpected
application error or unhandled rejection was observed.

Recorded separate processes PID 6 → 14, snapshot 1,576,097 bytes,
cold restore 1,036 ms. This verifies the application workflow and
live heap continuation, not every feature or all browser behavior.
