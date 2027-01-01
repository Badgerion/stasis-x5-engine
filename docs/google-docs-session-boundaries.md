# Google Docs: public bootstrap and session boundaries

This continues the original public sample diagnostic from PR #30 on released main `8b76b7d4967c819c4b7b014d73d0078f7b28bdf7`. No third-party sample editing, credentials, document API access, or account calls were attempted. The host denies every guest network request; only exact observed public application static URLs are captured with HTTPS, hash pinning, byte limits and no redirects/cookies. Do not put any user scratch link, session identifier, captured source, snapshot or document contents in Git.

## Reproduce

```sh
python3 bench/realworld/google-docs-public-prepare.py
STASIS_GDOCS_TRACE_TIMER_ERRORS=1 timeout 240s node bench/realworld/google-docs-public.mjs freeze
timeout 180s node bench/realworld/google-docs-public.mjs restore
STASIS_GDOCS_PREVIEW=1 python3 bench/realworld/google-docs-public-prepare.py
STASIS_GDOCS_PREVIEW=1 timeout 180s node bench/realworld/google-docs-public.mjs freeze
STASIS_GDOCS_PREVIEW=1 timeout 180s node bench/realworld/google-docs-public.mjs restore
```

The optional timer trace retains actual guest exception stack at the existing timer dispatch entrypoint and rethrows the error, never suppressing or changing app error behavior. The preview variant is the same official sample's distinct public read-only route; it cannot qualify as the required edit gate. Restore only a snapshot freshly produced by the corresponding freeze command; a timed-out or failed freeze must not replay a stale snapshot.

## Newly captured application resources

`kix_docos` was the next actual script requested by the original client in PR #30. Admitting it resulted in a further genuine request for `kix_pre_tertiary_deps`. These are same-origin app bundles, not private or account data:

| Bundle | Decoded bytes | SHA-256 |
|---|---:|---|
| `kix_docos` | 1,485,223 | `00f821949b09653889a800916c1891ce93174780afcc7e019203375b9aeef8f1` |
| `kix_pre_tertiary_deps` | 185,342 | `4b18cc9de1f2ef5599b630255a56e36281fd100d607e1c61a698888e7130a272` |

Both exact public requests returned HTTP 200. The new prepare script preserves the prior aggregate/individual byte bounds and refuses changed pinned module bytes. Google account/OG modules are not admitted.

The original `/edit` read-only UI with the first new module served produced 570 DOM nodes, two app canvas elements, seven menu items, zero `.kix-page` nodes, and the original 816 × 1056 content tile containing 442 black opaque pixels (`fnv` 2499106645). A fresh process restored the same app editor object and exact canvas bytes from a 28,237,378-byte snapshot (10.836s under shared-machine contention; native bootstrap 1.040s, original scripts 30.215s, freeze 9.626s). This is not a successful document rendering or View-menu interaction; the requested menu action still did not produce a verified View popup. There was one original `Deferred has already fired` error after startup ticks and no unhandled rejections. These are functional measurements from the real app, not a general browser-performance claim.

## Official read-only preview route and bounded reruns

The exact sample `/preview` served HTTP 200, 141,861-byte HTML (SHA-256 `b1bd965823a80552fddb4ec266e7400a274c0bc3346b1b1af6933f69c04d47cd`), 23 original classic script entries, the same exact 3,526,758-byte Kix core and 4,191,197-byte CSS, and the same pinned public dynamic app resources. Native initial page load returned in 1.567s, but the original script startup did not finish within the 180s process deadline during concurrent toolchain/compatibility workloads. No preview snapshot or interaction is claimed. An earlier more expensive diagnostic `/edit` rerun tracing each timer's registration stack also hit a 180s startup deadline before ticking; the trace was replaced with a lightweight exception-only timer dispatch probe. The lightweight rerun did execute all original script startup in 153.360s (native load 10.867s), then completed five timer checkpoints before the 240s hard process deadline while executing a later tick. It did not produce a new snapshot or isolate an exception stack. The genuine earlier `kix_docos` run and cold snapshot are separately identified above; timeout output is not a fresh pass.

## Actual blocked requests

In this run the following observed GET routes were denied deliberately. Document identifier and query values are never logged, nor are header values. Every request was rejected locally, not sent to Google.

| Redacted route | Credential mode | Notes |
|---|---|---|
| `/document/d/[redacted]/test` | `include` | Session-bearing connectivity exchange, including `sid`, `id`, `MODE` query keys. |
| `/document/d/[redacted]/trash/read` | `same-origin` | Document-specific state. |
| `/document/d/[redacted]/peruserchrome` | `same-origin` | Per-user document/editor chrome state. |

The same-origin document/per-user requests repeated on restoration. They are not public static application resources and are not replayed as though they were captured fixtures. Account-related modules remain denied. This establishes an actual session/document-network dependency rather than an excuse to bypass normal access. A real Deferred double-fire was reproduced under this incomplete network configuration; its ultimate cause is not yet isolated from application error/retry paths. No runtime compatibility patch was guessed from a minified application error.

## Eventual authorized disposable-document test

Google's official [sharing documentation](https://support.google.com/drive/answer/7166529?hl=en) explains both Editor permissions and opening an Anyone-with-the-link file without an account, subject to owner/workspace sharing policy. Its [privacy explanation](https://support.google.com/docs/answer/10381817?hl=en) confirms recipients possessing the specific direct link can view/edit when permitted. Thus a user-created, entirely blank and disposable document explicitly authorized for our edits, with link-only Editor permissions set by the user, may allow an anonymous editor session. Verify the provider actually grants editing before any mutation; if it requires sign-in, stop rather than circumvent. No private user spreadsheet/document is needed. Sharing must remain a conscious owner decision; revoke it after testing. Do not publish or put the scratch URL into public source, logs or artifacts.

Even legitimate anonymous editing is a separate engineering gate from this bootstrap: Stasis is a resumable runtime, not yet a complete browser-session transport. For example, `src/network.js` explicitly rejects guest cookie headers and removes response `Set-Cookie`; the trusted `NetworkPolicy` validates a guest request and result but does not itself manage a transport or cookie jar. Same-origin credential mode does not conjure a provider session. A legitimate scratch test would need a separately reviewed, origin- and *exact disposable document* scoped host transport, narrow method/resource admission, ephemeral anonymous session storage outside snapshots (or a separately authorized provider login mechanism), no cross-origin credentials, durable mutation handling without duplicate edits on restore/retry, and no user cookie copying. An authenticated account implementation should be designed around user-authorized session handling rather than arbitrary saved cookies. No such transport was turned on in this diagnostic.

Final gate remains: provider-granted editor access, actual rendered disposable-document text, first actual edit, exact cold state/identity and another genuine edit with provider verification and no repeat mutation. Neither partial canvas restoration nor a public static preview establishes that gate. No checklist item for actual Docs document edit has been checked.
