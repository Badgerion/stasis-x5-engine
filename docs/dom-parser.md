# Inert document parsing and text codecs

Stasis supplies `DOMParser.parseFromString` for HTML and XML-family MIME
types and `document.implementation.createDocument` for namespaced XML
documents. Parsed documents are guest heap trees, not a second active
browsing context. Their nodes and custom listener closures can be retained,
cloned, imported or adopted and survive cold restoration.

## HTML

The parser calls the same Rust HTML tokenizer and tree builder used by
native document loading, via the built-in pure native layout callback's
`inertHTML` option. This path performs **no layout or stylesheet resolution**,
does not attach declarative shadow roots, and disables scripting-mode
`noscript` raw text. It preserves the native parsed tree, including implied
HTML structure, HTML entities, SVG/MathML namespaces, and inert template
contents. It does not execute scripts, resolve stylesheet URLs, upgrade
custom elements, attach inline event handlers or expose the live document's
cookies or browsing context. Parsed script nodes stay inert on adoption
and cloning. The input limit is one million UTF-16 code units (native UTF-8
input additionally capped at four MiB); native parser nesting is bounded at
256 open nodes.

This is an inert parsing path, **not a sanitizer by itself** and not a claim
of full HTML Standard parsing or security parity with Chromium. In
particular the separate lightweight guest innerHTML fragment parser does
not yet implement the entire HTML tree-building algorithm. Detached
HTML document and parser support do not grant extra network permission.

Element/Node prototype getters expose actual node type, name, owner,
parent, children and namespace data. Live NodeIterator updates its pointer
on removal, so the caller can traverse and mutate a tree without restarting
or skipping surviving siblings. Namespaced attributes retain their actual
qualified names, namespaces and values across clones and snapshots.
Attribute dictionaries have null prototypes.

## XML

The guest honors `text/xml`, `application/xml`, `application/xhtml+xml`,
and `image/svg+xml`, validates matching qualified start/end tags,
namespace declaration and duplicate expanded attributes, predefined and
numeric character references, comments, processing instructions and CDATA.
Malformed source returns an XML document containing a namespaced
`parsererror` element. Unsupported MIME types raise TypeError. Range
limits are explicit: one million UTF-16 code units, 256 levels, 100,000
nodes, and 4,096 attributes per element. DTD and external entity expansion
are deliberately unsupported; these inputs fail closed rather than
invoking a resolver. This is a bounded XML subset, not a DTD-validating
processor or complete XML serialization implementation. Runtime HTML
DOMParser is explicitly unavailable in realms that lack the pure native
parser callback.

## Text decoding

Page and dedicated worker realms now share a heap-local TextDecoder
implementation for UTF-8, UTF-16LE and UTF-16BE, with standard labels,
BOM recognition, `fatal`, `ignoreBOM`, valid buffer views and streaming.
Incomplete sequences retain at most three bytes in the decoder object
and are restored with its state. TextEncoder exposes UTF-8 and
`encodeInto`. Unsupported legacy encodings raise RangeError rather than
being silently misdecoded as UTF-8. These semantics are tested against
native Node decoding over deterministic valid and invalid byte vectors,
streamed splits, and partial page/worker sequences across restoration.

This distinction matters for Monaco 0.55.1: its actual StringBuilder
decodes a Uint16Array via `TextDecoder("UTF-16LE")`. The old UTF-8-only
decoder returned interleaved NULs in generated markup, so its view-line
nodes became text instead of rendered elements. Also,
`document.queryCommandSupported` reports unsupported legacy editing
commands truthfully (there is no ambient host clipboard). Dynamic,
small and large CSS viewport units use the current embedder viewport
(Stasis has no retractable browser chrome).

## Verification

`test/dom-parser-resume.test.mjs` uses the actual DOMPurify 3.5.1 library,
the version deployed by Dillinger, as a pinned **development-only**
dependency. It verifies that the real sanitizer removes script elements,
event attributes and dangerous JavaScript links (including SVG attributes),
retains allowed nested markup, and can sanitize newly supplied input in a
separate restored process. No policy/hook replacement, sanitizer bypass
or library source modification is used. These regression cases do not
certify every possible mutation-XSS or sanitizer configuration.

`test/text-codec-resume.test.mjs` independently tests the codec against
Node and verifies streamed decoder state across a page/worker snapshot.

The strict full Dillinger application diagnostic is available as:

```sh
python3 bench/realworld/prepare.py markdown
node bench/realworld/dillinger-drafts.mjs freeze --editor
node bench/realworld/dillinger-drafts.mjs restore --editor
```

This bounded anonymous public application probe attempts only same-origin
HTTPS reads and Monaco's public pinned CDN directory. It uses Monaco's
actual editor and keyboard command, actual markdown renderer and DOMPurify,
and asserts rendered view lines, sanitized preview, local saved draft,
model identity and selection before/after a separate-process restoration.
It never replaces the editor, preview, source or application store.
``STASIS_REALWORLD_NATIVE_LAYOUT_HELPER`` may optionally point to an
exact-source rebuilt native helper instead of portable native WASM.

### Confirmed upstream Monaco gate and remaining Dillinger limitation

```sh
node bench/realworld/monaco-editor.mjs freeze
node bench/realworld/monaco-editor.mjs restore
```

This fixture uses the unmodified upstream Monaco AMD loader, editor main,
Markdown extension, CSS and actual 251,818-byte editor worker from the
pinned public CDN directory (a virtual same-origin document to exercise
the existing worker policy). No fake source, model or renderer is installed.
It uses a native 500×260 editor viewport and sends Monaco's public keyboard
type command. It verifies real view-line text, actual model and selected
cursor state, freezes, restores in a separate process without bootstrapping
the editor again, verifies the same editor/model/DOM object identities and
types a second edit. The standalone gate passed with an 11,157,139-byte
snapshot, 676 ms cold restoration, real `# First edit` and `**bold**`
lines before and `# Restored edit` and `**again**` after restoration, with
no logged errors or unhandled rejections. This is editor logic and native
view-line DOM evidence, not Chromium pixel/compositor parity.

The deployed Dillinger initial app now hydrates the actual Monaco model,
mounts its real view lines, and displays its actual sanitized Markdown
preview, with 505×584 editor geometry for the configured 1280×800 viewport.
A preceding editor experiment also observed the real keyboard edit
propagating to the application's local session and DOMPurify-generated
preview, with `onerror` and `javascript:` values removed. The stricter
combined Dillinger gate remains **NOT_PROVEN**: after typing, the site's
actual Monaco loader creates a same-origin Blob worker whose classic
script calls cross-origin `importScripts` into Monaco's pinned CDN
directory. The current Stasis worker URL/source gateway intentionally
requires same-origin worker imports, so the real worker rejects with
`worker URL unavailable or blocked`. No origin guard was weakened to
make that test pass. Explicit host-authorized cross-origin worker
script dependencies remain a distinct compatibility task. The normal
Dillinger draft-metadata gate is separate and does not claim editor parity.

### Compact transfer of repeated computed styles

Live relayout and the Node engine's initial native document load request
`compactStyles: true`. The same native cascade and geometry calculation
run as before; only the transport changes. The transfer may carry a
`styleTable` with a dictionary of `[property,value]` pairs and a list of
styles (arrays of pair indices); each styled node has a `computedRef` into
that list. The guest stores immutable maps shared only by nodes with identical
computed values. Each public CSSOM declaration remains independent. The
dictionary is derived anew on each layout call; the snapshot retains the
ordinary guest-owned references, never host state. Native cascade shares
inherited custom-property maps and encodes each such map once rather than
cloning thousands of theme properties per descendant. Custom layout providers may ignore the
option and keep returning the original expanded `computed` maps.
Standalone `nativeLayout()` and Rust's public parse transfer keep the
expanded representation by default. The 16 MiB input and 64 MiB output
limits are unchanged; this is lossless deduplication, not truncation.
