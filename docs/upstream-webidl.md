# Upstream WebIDL and WPT increment

The source here is the real, published [WHATWG HTML Standard](https://html.spec.whatwg.org/multipage/), extracted by [W3C Webref](https://github.com/w3c/webref/blob/97c84578ed5d97147e56ea64e23a07ae03a24532/ed/idl/html.idl) at commit `97c84578ed5d97147e56ea64e23a07ae03a24532`. The exact extraction has SHA-256 `5c2402ba567043cf86a239166491f8451e9c4a0b33415b022ec4dec1f2271e3d`. Webref's MIT notice is retained in `tools/WEBREF-LICENSE.txt`. This compact generated declaration table is separate from the Stasis-specific implementation.

```sh
python3 tools/generate-html-reflection.py --check
# Or, for an offline cache of the exact same upstream IDL:
python3 tools/generate-html-reflection.py --idl /path/to/html.idl --check
node --test test/webidl-reflection-resume.test.mjs
```

The generator fails on a changed upstream hash, missing interface, or an unreviewed member syntax. It currently covers seventeen simple HTML element interfaces and twenty-five reflected members. This is a deliberate subset: it does not fabricate unsupported URL/enum/numeric reflection, full HTML constructor machinery for customized built-ins, navigation, window event-handler mixins, or behaviors of specialized elements. Existing specialized classes are unchanged.

Real per-realm HTML interfaces share the existing HTMLElement base, have proper names, prototype descriptors, constructor legality, receiver branding and tag-specific DOMString/legacy-null-to-empty/boolean reflection. They use the current DOM tree's mutation/attribute machinery, not duplicate shadow attribute state. Elements created through native document hydration, guest parsing, createElement and createElementNS, clone, import and adopt enter the proper identity paths. Mixed-case namespace creation does not silently turn uppercase names into lowercase specialized interfaces. HTMLMetaElement's actual `content` string is now reflected for arbitrary metadata, including VS Code's version/configuration metadata. A repaired internal template-content discriminator prevents generic public content values (or unrelated custom element properties) from becoming phantom document fragments during ownership, comparison, serialization or geometry transfer.

The focused tests cover native markup, descriptors, invalid receivers, constructor calls, string and boolean conversions, MutationObserver old values, cloning/import/adoption/namespace identity, opaque frame constructors and a fresh OS process restoring both the original node and accessor/constructor objects across realms. This remains compatible with the existing heap snapshot policy: bootstrap source changes are fingerprinted, not permission to open an incompatible old guest image.

## Genuine upstream Web Platform Tests

The runner in `bench/conformance/wpt-subset.mjs` uses the original upstream [web-platform-tests/wpt](https://github.com/web-platform-tests/wpt/tree/2aa891eb3024f058cba64dd21b947b49320ecafd) commit `2aa891eb3024f058cba64dd21b947b49320ecafd`. The BSD-3-Clause source license is in `bench/conformance/WPT-LICENSE.md`; the upstream test source and its actual `resources/testharness.js` are fetched as unchanged, bounded, SHA-256-verified anonymous public assets into ignored `realworld-results/wpt` on demand. No WPT assertions are recreated, no result is manufactured, and no WPT source is committed. For HTML tests, the actual native document is loaded and the original inline test scripts execute; the report-only HTML UI is omitted in favor of upstream completion callback results. The worker-only tests run inside true isolated dedicated worker contexts and receive genuine harness completion messages through structured clone. A finite tick budget makes missing completion an error. Each file executes in a fresh engine; expected subtest counts and nonzero statuses are checked.

```sh
# Strict supported subset: must be green for release.
node bench/conformance/wpt-subset.mjs --supported-only
# All selected originals; new failures are nonzero. No expected failures
# are counted as PASS.
node bench/conformance/wpt-subset.mjs
# Isolate a single file:
node bench/conformance/wpt-subset.mjs --test=dom/nodes/Element-removeAttribute.html
```

Final full pinned run: all eighteen source files, seventy-one subtests, zero failures; each real upstream completion status was zero. Coverage is representative, not the full WPT HTTP service. The supported files include DOM attribute presence, event constructors/once dispatch, CSS.escape and inline style attribute mutation, clear/length for both Storage objects, Fetch Headers case/combining/iteration, dedicated worker blob URL instantiation and revoke semantics, worker base64 and custom events, and a worker event-handler replacement crash regression. Two generic bugs discovered by WPT were corrected: Event requires its type and exposes the legacy srcElement/returnValue state, and clearing the last inline CSS declaration keeps an empty reflected style attribute instead of deleting it.

The initial diagnostic exposed two further real gaps, now fixed with generic implementations. A lazy ordered attribute list supports multiple distinct namespace/local-name records with the same qualified name, keeps each Attr object detached/replaced correctly, and preserves DOM mutation order and namespaces; ordinary elements still use the existing compact attribute map. Additional original WPT Element-setAttribute and Element-setAttributeNodeNS cases verify qualified-name order, namespace-local lookup and prefix replacement. Frame sandbox/source and script/base/link/image authority read only null-namespace HTML attributes, tested with foreign-namespace collisions and cold restore. Native layout's background shorthand now expands recognized single colors, none and CSS-wide values into the supported background longhands before cascading. The genuine stylesheet attribute-selector invalidation case now sees the initial red background and subsequent !important white background, without changing the original WPT assertions. This is a single-color shorthand subset, not general layered background/image grammar or namespace-aware native CSS selectors. A full browser/server WPT sweep, storage partitions, CORS/network protocol servers, comprehensive IDL harness and rendering/reference tests are not covered here. The Fetch Headers tests exercise the standard network API object, not external egress; existing Stasis network tests remain the transport and authorization regressions.

No site-specific API spoofing, Chromium dependency, or Hollow changes.
