# Classic script cleanup and legacy timing

The prior public-site screen found a Turbopack/Next `document.currentScript`
invariant and a separate Next measurement of `navigationStart` that threw
because the runtime treated all string endpoints as ordinary marks.

Classic parser-script and authorized external classic resource tasks now
perform their cleanup Promise-job checkpoint with the currently executing
script still set. Nested inline author-script execution and nested job
drains do not start another checkpoint. Module evaluation still has null
currentScript; external load handlers and subsequent timer callbacks do not
inherit the script. The native checkpoint and outer host entry share the
same 25,000-job, interrupt and nested-Wasm fuel allowances. Errors and
exhaustion remain recoverable, without resetting limits per script. This
implements a bounded part of the HTML script processing model, not full
parser blocking/async/defer scheduling.

The legacy User Timing endpoint `navigationStart` measures from the actual
injected document time origin (zero relative time). Reserved legacy timing
names cannot be marked; unobserved transport/lifecycle phases remain zero in
the legacy timing interface and throw InvalidAccessError as measure
endpoints, rather than pretending resource times were measured. A new document
resets the origin; a restored one retains it.

The DOM additionally exposes actual live attribute nodes and a live
NamedNodeMap, rather than a detached attributes array. That supports
frameworks removing attributes from a captured collection while hydrating.
Attribute value updates, removal, identity, transplant ownership, and
cold restoration use the real attribute store. This is a non-namespaced
subset, not complete DOM Namespaces support. This increment initially deferred
top-level Window relationships: restoring accurate parent/top/frameElement
activated a toolbar overflow update loop in the actual Excalidraw deployment.
The subsequent [scoped selector correction](browser-compatibility.md#scoped-selectors-and-top-level-window-relationships)
fixed the underlying missing `:scope` query semantics, and the real top-level
drawing gate now passes with the relationships enabled. Existing sandboxed
iframe proxy semantics remain unchanged.

Regression tests exercise microtask ordering/identity, subsequent timer
scope, bounded job recovery, relative timing, and live attribute removal
through cold restoration. Relevant standards:
[HTML script element execution](https://html.spec.whatwg.org/multipage/scripting.html#execute-the-script-element),
[User Timing legacy timestamp conversion](https://w3c.github.io/user-timing/#convert-a-name-to-a-timestamp).

On the previously captured unmodified public deployments, Dillinger's
Next script boot no longer throws the currentScript invariant or the
subsequent missing removeAttributeNode exception. React's documentation
site no longer throws the navigationStart mark exception; its route data
requests advance. Neither actual editor nor gallery action is proven yet:
Dillinger reaches an error/reload view, and React's gallery is not mounted
in the bounded harness. JSON Editor Online's separate Astro bootstrap
failure remains. Do not count any of these as a feature pass.
