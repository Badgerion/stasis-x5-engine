# Promise-independent microtask scheduling

Page and worker realms retained a queueMicrotask fallback that consulted
the mutable public Promise constructor for each call. A browser-oriented
Promise polyfill can legitimately use queueMicrotask as its scheduling
primitive and also replace Promise. Calling the replaced constructor from
queueMicrotask then creates unbounded recursion.

The actual HN Algolia Webpack application includes core-js and React.lazy.
The original bundle stalled inside the lazy loader's Promise.resolve
before mounting. A diagnostic-only tracing copy isolated the exact
loader; after retaining the initial intrinsic Promise, resolved anchor,
then function, reflect apply and fixed private constructor species in the
queueMicrotask closure, the unchanged public bundle boots and mounts its
search input. This does not install fake PromiseRejectionEvent support or
rewrite application code. Scheduling stays in the native guest job queue,
with state retained after cold restoration. The existing fallback's
promise-based error-reporting behavior is otherwise unchanged.

The regression replaces both the public Promise.resolve and native
prototype's public then method, verifies nested microtask delivery, and
restores a pending timer that queues another microtask. A page can no
longer make this scheduling primitive recurse via Promise replacement.
