# Original Figma Design and Prototype startup stress diagnostic

Release base `432d76b4d34da168bb4d0eec30b007ce0a6c8ac0`. Tested
2027-01-01, anonymous, no authenticated session or mutation. Both URLs
refer to the official [Figma Embed Kit example](https://developers.figma.com/docs/embeds/embed-api/):

- [Actual Design app](https://www.figma.com/design/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples)
- [Actual Prototype app](https://www.figma.com/proto/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples?node-id=5-3)

Each original HTML returned HTTP 200; no editor or prototype app
permission was inferred merely from this response. The documented
`embed.figma.com` iframe route separately redirected to Figma's genuine
cookie/interstitial shell; the direct standard app URLs are not that
interstitial or a static design preview.

The local diagnostic parses the entire captured original HTML with the
shipped native layout/DOM transfer provider. It executes the original
first three inline startup scripts (including the browser capability
gate), without redefining the site's function or browser globals. Public
captures are local only, not redistributed in this repository. No
external app bundles are fetched or executed after the gate rejects the
runtime.

```sh
node bench/realworld/figma-capability-gate.mjs
STASIS_REALWORLD_REUSE_CACHE=1 node bench/realworld/figma-capability-gate.mjs
```

| Actual entrypoint | HTML bytes | Original script elements | Initial JSON characters | Mode | Parse / complete gate diagnostic |
|---|---:|---:|---:|---|---:|
| `figma_app` | 846,208 | 247 | 678,370 | default | 802 / 1,453 ms |
| `figma_app` | 846,208 | 247 | 678,370 | experimental WebGL2 | 669 / 1,064 ms |
| `prototype_app` | 748,064 | 50 | 654,930 | default | 797 / 1,079 ms |
| `prototype_app` | 748,064 | 50 | 654,930 | experimental WebGL2 | 417 / 768 ms |

Design HTML SHA256
`506f25b01c909f1a617f16520574225d23a2b802e635c93fd4f45f8808ba4620`.
Prototype HTML SHA256
`c74ef236e7b9aafa86eb108c0c511e78d1cb40d11fd46f5533bc39b98d265e62`.
Both original startup checks had identical source SHA256
`5601cee3136fdbf5b8ce557d8e99b30db61b4db94cc1aa2e911ccc939023fb3c`.
Observed timings are local functional measurements, not production
browser benchmarks.

## Actual blocker

All four original startup executions returned each of the three script
results as OK, then the site's actual gate returned false, set
`isUnsupportedBrowser` true and assigned `/unsupported_browser` to
`location.href`. The canvas count remained zero. Stasis does not follow
this assignment as a full browser navigation in this diagnostic; the
site's own rejection state is enough to stop attempting the editor.

The gate checks existence of five APIs:

| Required by original gate | Default | Opt-in experimental WebGL2 |
|---|---|---|
| `ArrayBuffer.prototype.resize` | absent | absent |
| `Promise.withResolvers` | present | present |
| `Set.prototype.union` | absent | absent |
| `WebGL2RenderingContext` constructor | absent | present |
| `WeakRef` constructor | present | present |

The WebGL2 check only tests the constructor's existence. This is **not**
a real Figma context, shader, document, viewport, or rendering pass. The
experimental provider's scoped Modern2048 gate cannot establish Figma's
graphics compatibility.

Live guest test: constructing `new ArrayBuffer(4,{maxByteLength:8})`
resulted in 4 bytes, a four-element typed array view, and undefined
`resizable`, `maxByteLength`, and `resize`. The vendored QuickJS
`JSArrayBuffer` definition in `guest/quickjs/quickjs.c` holds a fixed
byte length and backing pointer, with no resizability or maximum-byte
length field. Its constructor reads the length but ignores the options
argument, and its ArrayBuffer prototype does not expose resize. The
typed-array structure has a fixed length and offset. Therefore this is
an actual underlying runtime limitation, not a missing feature flag.

A genuine implementation of
[resizable ArrayBuffers](https://tc39.es/ecma262/#sec-arraybuffer.prototype.resize)
must preserve buffer object identity across valid resize, maintain
maximum length and zero-fill/truncation, update shared backing pointers
and fixed-length versus length-tracking typed-array/DataView behavior,
enforce detached/out-of-bounds/budget semantics, and preserve these
relationships across Stasis's heap snapshots and transfer boundaries.
A JavaScript method-name shim or user-agent override would falsely
advertise support. The standard
[Set union](https://tc39.es/ecma262/#sec-set.prototype.union) operation
requires genuine set-like operand semantics, order, duplicate/equality
handling, and appropriate errors; its presence should likewise follow
real support. Neither is patched by this diagnostic.

**Outcome: ACTUAL_FIGMA_UNSUPPORTED_BROWSER_GATE**. Original Figma
entrypoint acquisition, intact native DOM transfer and original browser
gate execution are verified. Actual editable/viewer canvas, user
interaction, renderer, document access and fresh-process application
continuation remain unverified. No unsupported shell snapshot is
presented as an app resumption success.
