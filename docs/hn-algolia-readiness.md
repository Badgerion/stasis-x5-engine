# Hacker News Algolia public search

The genuine public HN Algolia page (https://hn.algolia.com/) previously
timed out while evaluating its original 2.6 MB Webpack bundle, before the
actual search UI mounted. Diagnostic-only tracing of the bundle isolated
the React.lazy loader's Promise.resolve().then call. The bundled core-js
Promise implementation uses queueMicrotask as its native scheduling
primitive; Stasis's previous fallback consulted the mutable public
Promise again, recursively entering the polyfill. The
[Promise-independent microtask fix](native-microtask-scheduling.md)
preserves scheduling through intrinsic Promise job objects and resolves
the hang. The original public bundle executed in 673 ms in the follow-up
probe (not a controlled performance benchmark); it was not patched.

## Real search/restore gate

Capture the actual public HTML, JavaScript and CSS, then run two separate
processes:

    python3 bench/realworld/prepare.py hn
    node bench/realworld/hn-search.mjs freeze
    node bench/realworld/hn-search.mjs restore

The gate can also opt into the same-source bounded native layout helper
with STASIS_REALWORLD_NATIVE_LAYOUT_HELPER.

The deployed browser client sends single-index Algolia POST query
requests, which are search reads rather than server mutations. The
trusted fixture uses a scoped read-only policy to authorize **only**
the exact public index query, the anonymous application credentials
already included in the site's public bundle, bounded query parameters
and approved HTTPS origin; it translates that operation to Algolia's
equivalent anonymous GET index search. The real response body/status
and CORS headers are returned to the original app request; no result
is generated, replaced, or synthesized. The host never issues an
external POST, analytics upload, arbitrary mutation or private account
request. The unrelated bundled analytics script requests are refused.
The permitted public response body is cached by hash for reproducibility.

Observed fresh-process feature gate on January 1, 2027 with the
same-source compact native layout provider:

| Action | Actual response and rendered UI |
| --- | --- |
| Initial real input edit: QuickJS | 1,722 filtered hits; first story: QuickJS JavaScript Engine (HN item 20411154); 30 rendered articles |
| Fresh restore before any ticks | Identical search input and first article object, query and original result links |
| Second real input edit: WebAssembly | 3,743 filtered hits; first story: Calls between JavaScript and WebAssembly are finally fast (HN item 18168400); 30 rendered articles |

The input is changed through its real native input value setter and
normal input/change events; app state and callbacks remain its own.
The actual first result title and HN links are matched against the
captured response. The snapshot was 5,625,027 bytes, and restoration
took 2,660 ms under concurrent load; this is not a controlled benchmark.

Captured public source and search-response identities (not redistributed):

- main-6e634771f729331a3c3c.js: 2,608,202 bytes, SHA-256
  f48dff8be99597e2f1e8f245c36aa4e989b8b1cdb2f272d1064097d8039fa35c
- QuickJS actual filtered response SHA-256
  9a0544b35f771a01612e904e8f0f812679342c093ce22bcd07a05123739f313d
- WebAssembly actual filtered response SHA-256
  c930a54763bea531f288dac0097d9d71c9beb4a4f2b12ca28959503bb27df642

This is a genuine anonymous search, result rendering and cold continuation
gate, not support for all HN features, third-party analytics, account
actions, or browser-wide compatibility.

A separate default portable compact-layout run also passed both phases
using the same genuine captured search responses. It retained the
debounced QuickJS query in the actual location URL on the saved page,
in addition to the editor and result identities. The final strict
restore checked matching real story IDs and absence of unexpected
console errors/unhandled rejections before and after the new query.
