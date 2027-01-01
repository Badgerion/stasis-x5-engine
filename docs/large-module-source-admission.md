# Explicit raw module source admission

This is a bounded transport and registry change, not broad browser
compatibility or a streaming/incremental ECMAScript compiler. The default
`moduleResolverHostEntry` / Rust `module_resolver_host_entry` continues to
admit at most 8 MiB source text. There is no implicit network transport.

## Opt-in API

```js
import {createEngine, largeModuleResolverHostEntry, moduleResolverHostEntry} from 'stasis-x5-engine';
const exact = 'https://application.example/workbench.js';
const host = {
  ...largeModuleResolverHostEntry([exact], url => capture.get(url) ?? null,
      {maxSourceBytes: 32 * 1024 * 1024}),
  ...moduleResolverHostEntry(url => ordinaryCaptures.get(url) ?? null)
};
const engine = await createEngine({host, pool:false, maxGuestMemoryBytes:512*1024*1024});
// Host decides which captured resources are lawful and authorized.
```

Rust equivalent: `parse::large_module_resolver_host_entry(urls, resolver,
max_source_bytes)` returns a validated host table entry. The finite exact
canonical HTTPS URL set (1–128 entries, sorted, no credentials or fragments)
and source byte ceiling (1–32 MiB, never higher) are hashed into the private
host capability name, which is bound by the existing snapshot host table
hash. Restoring with a different URL set or ceiling is refused. As with
other Stasis host callbacks, the host remains responsible for actual
origin/egress policy and for providing consistent authorized content.
There is only one raw-source policy per host table.

The raw capability is not registered as a JavaScript host function. Only
the main native module loader can use it; preloaded guest source has
precedence, and unavailable capture falls back to the ordinary explicit
resolver. Workers, iframes, classic script reads and stylesheets cannot
retrieve large-source bytes via that capability. The raw loader retains
one stable UTF-8 buffer in linear memory per URL and passes its pointer to
QuickJS; it does not create a giant JSON envelope, guest JSON-parsed JS
string, or subsequent JS-to-C UTF-8 copy for that source. Native module
graph identity, import metadata, live exports, source identity checks,
and ordinary module resolution remain intact.

The existing two-phase guest/host call is used with a private raw
operation format (finite byte budget on sizing call, exact copy length,
one resolver callback, explicit cancellation on allocation failure).
The host cache is tied to the call sequence, host ID and existing tenant
generation. Oversize or invalid UTF-8, callback faults and denied URLs are
distinguished from successful transfers; Rust never serializes the raw
source into a JSON value envelope. The outer guest-memory hard ceiling,
existing deadline policies, and default 64MiB ordinary bridge are unchanged.
Raw source bytes count conservatively against the existing combined 64MiB
registry accounting (ordinary strings continue to count UTF-16 code units),
1,024 entries; independent C bounds also enforce no source above 32 MiB,
64 MiB raw aggregate, 1,024 raw entries. An admitted source is intentionally
retained for stable module identity across restore; QuickJS compiler-owned
bytecode, function source and constants are separate additional memory.

General parser/evaluation work remains synchronous. Node callers needing
hard deadlines should use the process-supervised host session; Rust callers
can use the existing Wasmtime epoch execution policy. The memory ceiling
bounds guest linear memory, not entire host RSS. This change intentionally
does not claim large classic scripts, streaming parser support, or VS Code
editor compatibility.

## Reproducible evidence (baseline Bellard QuickJS snapshot runtime)

January 1 2027, local diagnostic on original 8b76b7d repository plus source
patch 4418203 and focused tests. Baseline patched guest SHA256
`e8aec0ec5b1fc801e5cf55b9405e4543bdca05b0c174270d3d3fccdfec05d916`.
The parent will rebuild against the upgraded upstream guest; these timings
are not measurements of that later integration. Each command ran as a
separate Node process with an explicit timeout, on a shared workstation.

```sh
node --test test/large-module-resume.test.mjs
node bench/realworld/large-module-transfer-profile.mjs ordinary 7
node bench/realworld/large-module-transfer-profile.mjs raw 7
node bench/realworld/large-module-transfer-profile.mjs raw 25
timeout --kill-after=5s 120s node --max-old-space-size=768 bench/realworld/vscode-heavy.mjs raw-source
timeout --kill-after=5s 45s node --prof --prof-sampling-interval=5000 --logfile=raw-parser.log --max-old-space-size=768 bench/realworld/vscode-heavy.mjs raw-source
node --prof-process *raw-parser.log
```

**3/3 Node regression tests passed**: 9MiB source containing a real live
module with dependency, Unicode and mutable exports; default cap refusal;
exact host policy digest and mismatch refusal; fresh OS Node process
restores identical namespace and continues mutation without refetch;
raw-private capability and worker/classic confinement; invalid URL,
duplicate URL, oversized UTF-8, unpaired surrogate, empty source, callback
fault and ordinary fallback tests; combined registry quota and recoverable
outer 32MiB admission refusal with subsequent successful import. Rust
targeted parity and Rust→Node cold test are included in the source patch
for the integrated portable guest build, not claimed passed in this run.

Identical deterministic module with a long string literal, actual export
mutation and string length assertion (transport + compile/eval combined):

| Mode | Exact source bytes | Combined ms | Guest linear bytes before / after |
|---|---:|---:|---:|
| Ordinary JSON bridge | 7,340,123 | 1,714 | 16,777,216 / 42,336,256 |
| Raw bridge | 7,340,123 | 205 | 16,777,216 / 42,336,256 |
| Raw bridge | 26,214,491 | 1,897 | 16,777,216 / 74,973,184 |

All three executed the original generated module and returned the asserted
live export. There was no repeat host callback. These single-run timings
show reduced transport cost, not stable throughput ratios; linear memory
high-water for the 7MiB shape was unchanged.

### Original VS Code for the Web

Use the exact prior public [capture and diagnostic](vscode-heavy-stress.md)
(its capture script validates source SHA256, wire/decode sizes). The actual
unmodified original workbench JS, SHA256
`397bb01437179c43f3bf930eb158c07cb38877afe9a42014a0a0ecccd19a0d4d`,
26,828,547 bytes, traversed the new bounded raw source bridge and registry.
A diagnostic hook at source admission reports the exact point **before**
the compiler is entered, without modifying application source:

- Actual raw source admitted in 1,904ms including prior inline scripts,
  guest memory 47,185,920 bytes. Prior JSON bridge diagnostic reached
  122,159,104 guest bytes and was rejected at the registry boundary;
  these are different admission stages but show the same input with
  large transport duplication removed.
- Original raw source compile/evaluation call did not return before the
  120-second process deadline (exit 124). No workbench interaction or
  cold continuation was proven.
- Independent 45-second profiled run admitted the exact same source in
  1,521ms, same 47,185,920-byte linear memory, but **never reached the
  native compiler-return instrumentation** (existing import metadata hook)
  before exit 124. No changes to source contents or resource authority.

V8 statistical profiler reported 4,930 total ticks, 1,016 unaccounted.
Identifiable Wasm functions in Node profiler: `JS_NewAtomLen` 636
(12.9% of total), `define_var` 247 (5.0%), `dlmalloc` 141 (2.9%),
`next_token` 118 (2.4%), `js_parse_function_decl2` and
`js_parse_expr_binary` 106 each (2.2%), and `resolve_scope_var`
44 (0.9%). This is a bounded profile of the **early parser/compile
phase**, not complete parse time. Maintained QuickJS-ng commit
[56499f4](https://github.com/quickjs-ng/quickjs/commit/56499f410f593162fe2b64c782ca684fe0a3617d)
has a hashed local variable table; Bellard's current upstream retains
linear scope walks. However the sampled profile does not isolate
`find_var` (it may be inlined), and module-level lexical declarations
also use global-var/lexical scope scans. Re-profile the upgraded guest
before porting the specific optimization. No generic parser improvement
or editor pass claimed from raw transport alone.
