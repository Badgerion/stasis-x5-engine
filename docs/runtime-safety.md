# Runtime safety

The shipped WASM guest uses an explicit 2 MiB linear-memory C stack and QuickJS's stack guard, including interpreter entries that bypass bytecode frame allocation. A separate, conservative 256 KiB JS stack budget leaves room for error construction and C unwinding and should return `InternalError: stack overflow` rather than trapping on deep calls. The actual usable call depth depends on frame sizes and the host's independent Wasm stack limit. The Rust host permits 1 MiB of native Wasm stack so the checked guest guard fires first in deeper legitimate Svelte AST rendering.

Every external evaluation resets a fixed QuickJS interrupt-poll allowance (20,000 callbacks, each typically covering 10,000 interpreter polling points). Ordinary spinning JavaScript loops and recursive function calls cannot keep the interpreter forever merely by freezing the injectable browser clock. A microtask checkpoint processes at most 25,000 jobs; unfinished queued work stays in guest memory. An exhausted checkpoint raises a guest error. An evaluation that throws no longer silently drains more jobs before reporting its error. Error envelopes are JSON-encoded and preserve quoted/newline messages.

A bounded native diagnostic queue tracks up to 64 still-unhandled promise rejections in guest memory. `__stasisTakeUnhandledRejections()` returns `{rejections: [{promise, reason}], dropped}`; promises handled before the drain are removed and drained records are not repeated. The embedding browser may use this to surface rejections; this diagnostic API does not itself implement browser `unhandledrejection` / `rejectionhandled` event timing. The native `__stasisEvalClassic(source, filename)` primitive evaluates a classic script with its source URL, retaining global scope and allowing native relative dynamic imports. It does not authorize a URL or fetch anything on its own.

WASM traps (including uncaught host callback failures) abort native unwinding; linear-memory snapshots cannot repair the native stack global. Both hosts permanently discard the impacted engine and exclude it from pool reuse. JavaScript hosts expose `engine.poisoned`; Rust hosts expose `engine.poisoned()`. A trapped engine cannot evaluate or produce a valid new checkpoint. Restore the last known-good checkpoint with a fresh engine. Rust's existing infallible snapshot/memory helpers must not be called after poison; use `try_snapshot()`, `try_snapshot_full()`, or `snapshot_incremental()` to reject poisoned engines explicitly.

These are cooperative QuickJS execution bounds, **not an absolute wall-clock SLA or a sandbox for untrusted host functions**. Parsing/compilation, particular native built-ins and synchronous host functions may take longer without reaching an interrupt poll. Embedders must enforce their own request deadlines, heap/resource budgets and cancellation rules outside Stasis. Untrusted snapshots should not be accepted as trustworthy executable memory. Host callbacks cannot be forcibly interrupted by these budgets.

## Bounded snapshot containers and retained pool capacity

Both container readers cap headers at 64 KiB, reject declared memory above
the shipped guest's 2 GiB Wasm ceiling, and limit decompression to exactly
the declared full image size (or validated dirty-page payload size). Pagediffs
must have 4096-byte pages, bounded counts, unique ordered in-range indexes
and a resulting page-index checksum; invalid indexes are rejected before
writing any page. The chain has a physical bound of 18 artifacts (base,
direct diff at depth zero, and up to 16 chained diffs). A forged checksum
still does not authenticate an untrusted guest heap. A deployment should
set a much smaller per-session quota appropriate to its memory budget and
authenticate snapshots before restoration; this container ceiling is not
a guarantee of that deployment's resident memory limit.

Pool capacity now counts retained slots including reservations in flight.
Repeated or overlapping warmups cannot exceed it; a failed restore or
abandoned Rust lease releases the reservation. Tenant host closures and
cached callback results are cleared before returning an instance to idle.
The JS pool also bounds its timing samples. Both hosts still allow cold
fallback when the warm cache is full: a warm-cache byte budget is not a
strict admission limit for active sessions, and a deployment needs a
separate active-session resource policy.

### Per-session hard outer memory ceiling

Node accepts `maxGuestMemoryBytes` and Rust accepts
`GuestResourceLimits { max_guest_memory_bytes, nested_wasm_memory_bytes }`
with `create_engine_with_limits`, `create_base_image_with_limits`,
`restore_engine_with_limits` and `Pool::new_with_limits`. The value must
be a Wasm-page-aligned size between 16 MiB and 2 GiB. The default remains
2 GiB for backward-compatible workload admission. For budgeted deployments
choose a lower value based on measured site requirements.

The guest imports its outer linear memory from the host; WebAssembly's
actual memory type enforces the supplied maximum, not a post-allocation
heuristic. Wasmtime also installs a store resource limiter. Snapshot
admission rejects a declared memory image larger than the receiving host's
ceiling before decompression; a host may restore within a different outer
ceiling as long as the heap fits and other snapshot policies match. Node
segregates pooled instances by this maximum and Rust pool and cold
fallback both obey the same fixed policy. These bounds cover guest linear
memory, not total host RSS or host callbacks. Host code must still enforce
overall concurrency, response budgets and hard process deadlines.

The host bridge now checks request and response bounds (64 MiB, matching
the native guest's existing response ceiling) and guest-memory ranges
before copying bytes. Rust serializes responses with a bounded writer;
Node checks UTF-8 length before allocating a second copy. The temporary
response cache is consumed on delivery, not retained until a later guest
call. Host callbacks must still bound their own work/returned object size;
in-process Node JSON serialization is not a hard RSS limit.
