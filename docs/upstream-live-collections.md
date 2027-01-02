# DOM live collections and static selector lists (stage 3)

The deployed VS Code web workbench called `this.viewContainer.children.item(i)` in its original source (line 575, column 72196). The prior engine returned a plain array for `Element.children`; the application mounted a workbench but stopped view insertion. This change fixes the generic DOM interface rather than replacing application code.

References: WHATWG DOM [old-style collections](https://dom.spec.whatwg.org/#old-style-collections), [ParentNode](https://dom.spec.whatwg.org/#interface-parentnode), [Node](https://dom.spec.whatwg.org/#interface-node), and WHATWG HTML [document collections](https://html.spec.whatwg.org/multipage/dom.html#dom-document-images).

- `childNodes` is an actual same-object, live `NodeList` on nodes; `children` is an actual same-object, live `HTMLCollection`. Indexed values and length follow insertions, removals, replacements, parser and fragment movement. Both are realm-local, non-array interfaces, with exact retained identity across a cold checkpoint.
- `querySelectorAll` creates a static `NodeList`. Tag name, namespace tag name, class name and document name queries return live collections. Document forms, images, links and scripts expose same-object live HTMLCollections.
- `item` implements unsigned index conversion and null for missing entries. HTMLCollection named properties use null-namespace id, plus null-namespace name on HTML elements only; names are non-enumerable, respect prototype collisions, preserve tree order, and do not overwrite index properties. NodeList has the actual intrinsic Array iterator, keys, values, entries and forEach required by WebIDL; HTMLCollection has the iterable fallback. Neither public interface exposes mutable Array backing storage.
- Internal DOM algorithms still use compact backing arrays, avoiding public proxy overhead; frame bootstrap snapshots script lists with Array.from before array operations. Tests depending on the former nonstandard array escape use explicit conversion, with the same assertions.
- New Document() creates an empty detached document rather than synthesizing an HTML tree; internal active/HTMLDocument factory creation remains explicit. The existing HTMLDocument alias limitation is not addressed.
- Not claimed: complete WebIDL exotic implementation or every DOM collection family (HTMLOptionsCollection, form controls, table-related collections, MutationRecord lists, etc.), all selector grammar, or general browser parity. Descendant query collections evaluate membership against the live DOM; no complexity guarantee over very large collections.

## Reproducible unchanged WPT evidence

Original WPT pin `2aa891eb3024f058cba64dd21b947b49320ecafd` and official testharness.js as documented in [upstream-webidl.md](upstream-webidl.md). Added nine exact upstream files (SHA-256 and byte counts in the manifest) with **29/29 passing subtests** on guest wasm SHA-256 `17fc2d6b3fb26da1f7b2c303c2a36e5aa484c1eabea26adc9ad7c2efa9abd061` and this collection bootstrap. No original WPT rewritten or skipped.

```sh
node bench/conformance/wpt-subset.mjs \
  --test=dom/nodes/Node-childNodes.html \
  --test=dom/nodes/Node-childNodes-cache.html \
  --test=dom/nodes/Node-childNodes-cache-2.html \
  --test=dom/nodes/Element-children.html \
  --test=dom/nodes/ParentNode-children.html \
  --test=dom/nodes/NodeList-Iterable.html \
  --test=dom/nodes/NodeList-live-mutations.window.js \
  --test=dom/nodes/getElementsByClassName-empty-set.html \
  --test=dom/nodes/Element-getElementsByClassName.html
node --test test/dom-collections-resume.test.mjs
```

Original tests cover numeric conversion, named property enumeration and namespace filtering, actual iterable intrinsic identity, exact same-object children, and cache consistency after replacement. The independent package regression covers static membership, live class/tag/name updates, named collisions, namespace anti-spoof, read-only indices, and a partially consumed iterator crossing an OS-process checkpoint. It also checks an actual distinct sandboxed child realm before and after restoration. No application-source changes or website-specific methods.
