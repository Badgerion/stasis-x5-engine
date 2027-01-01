# Process-supervised Node sessions

The ordinary synchronous `createEngine` and `createPool` entry points
continue to use the guest's **cooperative** execution-poll limit. That is
not an external wall-clock timeout, especially inside native code or a
trusted synchronous host callback. A retained-pool byte limit does not
cap the number of active cold engines.

For a Node deployment that can start child processes, the optional
`createHostSessionManager` entry point adds explicit active admission
and externally supervised execution deadlines.

```js
import { createHostSessionManager } from 'stasis-x5-engine';

const manager = createHostSessionManager({
  maxActiveSessions: 4,          // starting + active + terminating children
  startupDeadlineMs: 30000,     // new or restored process initialization
  deadlineMs: 5000,             // each subsequent engine operation
  maxMessageBytes: 128 * 1024 * 1024
});

try {
  const session = await manager.create({
    engineOptions: { maxGuestMemoryBytes: 128 * 1024 * 1024 }
  });
  await session.eval('globalThis.n = 40');
  const checkpoint = await session.snapshotFull();
  await session.close();

  const revived = await manager.restore(checkpoint, {
    engineOptions: { maxGuestMemoryBytes: 128 * 1024 * 1024 }
  });
  console.log(await revived.eval('++n')); // 41
} finally {
  await manager.close();
}
```

Operations are asynchronous. Each session owns one dedicated process with
pooling explicitly disabled. The manager reserves an admission slot before
starting the child and rejects a new create/restore when the configured
active-session limit is exhausted (`host-admission-limit`). Admission is
released only after observed process exit, not when termination is merely
requested. A single session admits only one operation at a time; concurrent
requests receive `host-session-busy` instead of entering an unbounded queue.

The supervisor requests OS process termination (SIGKILL on POSIX) if the
operation's deadline expires. A monotonic deadline check also rejects a late
response if the supervisor's timer callback was delayed. The timed-out
session is poisoned, never checked into the pool and cannot be used again.
`waitForExit()` provides the observed code/signal; `close()` requests
termination and waits for exit. An unexpected child exit, actual guest trap,
or a protocol failure that leaves state uncertain also invalidates the
session. Ordinary recoverable guest exceptions retain the direct API
semantics. Save a checkpoint **before** work that could time out; the
supervisor does not create an automatic checkpoint while the process is
blocked. Restore previously acknowledged bytes in a new admitted session.

## Host callbacks

Do not attempt to serialize a live function, closure or NetworkPolicy
instance into another process. Host rules are explicit:

```js
// trusted-host.mjs (code you authorize to run locally)
export function createHostOptions(config) {
  let calls = 0;
  return {
    host: {
      ping: value => config.prefix + ':' + value + ':' + (++calls)
    },
    clock: () => Date.now()
  };
}
```

```js
const session = await manager.create({
  hostModule: new URL('./trusted-host.mjs', import.meta.url),
  hostConfig: { prefix: 'pong' }
});
await session.eval("ping('hello')"); // 'pong:hello:1'
```

The optional trusted local module must export `createHostOptions(config)`
and may return `host`, `clock`, and/or `layoutProvider`. The callbacks
execute in the child, preserving the existing synchronous callback boundary.
The host module itself can be asynchronously imported/initialized within the
startup deadline. Serializable engine options (`base`, `wasmBytes`,
`wasmPath`, `nestedWasmMemoryBytes`, `maxGuestMemoryBytes`) are supplied
via `engineOptions`. The manager does not allow a callback factory to
override memory/admission/pool policy. The guest snapshot still captures
guest state only; recreate trusted host state using fresh config on restore.
Use the direct Engine API when a live parent-process closure is required,
accepting its cooperative-only deadline behavior.

For queued network I/O, pass a plain policy descriptor containing
`documentUrl`, `scope`, and optional `allowWorkerNetwork`,
`allowMutations`, and `corsOrigins` (up to 128 explicit origins) to
`configureNetwork`, `drainNetwork`, and `completeNetwork`. The child
reconstructs the same native host `NetworkPolicy` checks each time; no
ambient network fetch or transport was introduced. The caller owns and
bounds the external transport separately, including when restoring leased
requests.

## Bounds and limitations

- The protocol accepts bounded length-prefixed serialized messages, with
  validated receive size before allocation; default 128 MiB, configurable
  1–512 MiB. This is **not** an RSS ceiling or a bound on transient serializer
  memory. The separately configured guest Wasm linear-memory cap still
  applies. A request too large to send is rejected without touching the
  guest; an untransmittable result retires that child conservatively.
- Deadlines cover the child process and its response, including guest
  work, host callbacks, native layout, snapshot/restore and message
  transfer. They start after the trusted caller serializes its request.
  They depend on a responsive supervisor and OS process scheduling, not a
  real-time kernel SLA. A blocked supervisor cannot issue a real-time
  kill; a late response is rejected when it resumes. Uninterruptible kernel
  states can delay observed exit, and the admission slot remains held.
- Child code executes under the same user, environment, filesystem and
  network privileges. This is **not a security sandbox**, hostile host-code
  executor, aggregate RSS cap, or guarantee of killing arbitrary descendant
  processes. A host callback/module is trusted code. Deploy with OS
  sandboxing/service supervision and external egress limits if required.
- Admission is per manager instance; use one supervisor per resource
  domain (or separately enforce shared infrastructure limits). The direct
  Node engine and default Rust host retain cooperative execution limits.
  The optional Rust epoch deadline below covers guest execution only. Process spawning may be unavailable in some restricted or Edge
  serverless runtimes; the feature is opt-in for supported Node environments.
- The supervisor attempts to terminate live children on normal process
  exit. External deployment supervision is necessary for abrupt supervisor
  death or OS-level process-group cleanup.

## Verification

`node --test test/host-session.test.mjs` uses real child processes and the
bundled native guest. It demonstrates active-slot reservation through
startup/termination, single-operation admission, recoverable ordinary
guest exception, a **noncooperative infinite synchronous host JavaScript
callback** terminated by SIGKILL at the external deadline with previous
checkpoint recovered in a new PID, a **noncooperative host WebAssembly
loop**, actual guest trap poisoning, infinite startup factory termination,
unexpected child process exit, oversized request and response handling,
partial framed IPC and unchanged trusted network-policy behavior. These
are process-level test results; no claim about universal process RSS or
absolute cross-platform kill timing is made.

### Rust: opt-in guest execution deadlines

The direct Rust host now also exposes an opt-in `GuestExecutionPolicy::EpochDeadline(Duration)` through `create_engine_with_execution_policy`, `restore_engine_with_execution_policy` and `Pool::new_with_execution_policy`. Existing constructors retain the cooperative guest interrupt counter and do not compile epoch instrumentation. For example:

```rust
use stasis_x5_engine::*;
use std::time::Duration;
let mut engine = create_engine_with_execution_policy(
    host_table(vec![]), system_clock(), GuestResourceLimits::default(),
    GuestExecutionPolicy::EpochDeadline(Duration::from_secs(2)),
)?;
engine.eval("globalThis.counter = 0")?;
let checkpoint = engine.try_snapshot_full()?;
# Ok::<(), StasisSnapshotError>(())
```

The alternate Wasmtime engine compiles epoch checks into the outer guest Wasm, including native QuickJS, parsers, and the nested-Wasm interpreter. One shared 5ms ticker advances its epoch; each store checks its own monotonic deadline. A public `eval`, `eval_frame`, or `tick` has one deadline (worker-pressure evaluations inside a tick share that budget). Bootstrap JavaScript uses the same policy; guest compilation, trusted runtime initialization, snapshot encoding/decoding, and host-side preparation are not subject to it. Idle time between operations does not spend a future deadline.

On expiry, `guest-deadline` retires the entire instance, including pooled stores, instead of returning a potentially inconsistent guest heap. Fallible snapshot methods refuse it; restore the last successfully completed checkpoint with explicitly chosen host policy. Deadline policy is not guest data and is not stored in the image. A normal cooperative guest exception remains recoverable.

This is a **guest-execution deadline, not a process watchdog or strict kernel SLA**: Wasmtime checks at instrumented guest function/backedge points, subject to host scheduling. A blocking native Rust host callback (including host layout, clock, or application callbacks) cannot be preempted by epochs. If it eventually returns after the deadline, the result is rejected and the store is retired; if it never returns, the caller is still blocked. Host I/O and all native host computation need their own deadlines or process supervision. Epoch execution does not bound process memory/RSS or provide active-session admission. Use an external supervisor and OS isolation for those constraints; the Node subprocess manager above is a separate supported host path.

The single-operation reservation includes trusted caller serialization:
V8 may invoke enumerable getters while encoding an object, so a reentrant
session operation receives `host-session-busy` rather than sharing a
wire ID with the original request. If a getter closes the session, its
original request is not dispatched. As before, this synchronous parent
serialization is not covered by the child deadline and is not untrusted
code execution isolation.

An additional process-level regression runs two independent active tenants
inside one two-slot manager, triggers the external 2,500ms timeout in the
first child's noncooperative host callback, verifies that the healthy child
continues independently, and refuses a replacement until the retiring
process actually exits. The former tenant's original 1,614,295-byte guest
snapshot is then restored into a new PID, and both tenant values and host
factory callback counters remain independent. Another regression admits a
16 MiB and a 64 MiB capped child concurrently; the smaller guest cannot
allocate 32 MiB, and a 45,940,736-byte expanded guest image (compressed
1,612,313 bytes in the local fixture) cannot be restored under the smaller
cap. The healthy larger child retains its actual array contents. These
checks measure Wasm linear-memory admission, not total child RSS; stale
snapshots must remain authenticated and access-controlled by the embedder.

The simultaneous Rust deadline regression uses independent stores on the
same epoch ticker. The 100ms short store executing a guest infinite loop
was retired after 220ms in the local scheduled run; the 3,000ms long store
completed its genuine native 350ms host callback after 361ms and retained
its own active guest state. This verifies independence and late-result
rejection rather than an exact timing SLA. The compiled Wasmtime cache
publication test concurrently reads the same cache path while writers
replace complete files, observing only complete old/new byte images. The
exact supervisor review passed 11/11 Node process tests, 50/50 Rust unit
tests and 4/4 Rust deadline integration tests. The native compiled cache is
trusted executable data and requires an embedder-controlled private cache
location; disable disk caching if that assumption cannot be guaranteed.

Unix compiled-cache admission verifies absolute directory components using
non-following opened directory descriptors, including the default
`HOME/.cache/stasis-x5` location and any custom cache directory. A trusted
sticky ancestor such as `/tmp` is permitted; arbitrary group/world writable
ancestors, symlinks, foreign-owned directories, and a non-private leaf are
not. The opened artifact must be regular, current effective-user-owned,
private, and single-link. Its byte size is bounded at 128 MiB. A versioned envelope verifies the
exact serialized payload length, expected guest plus Wasmtime engine
configuration compatibility key, and SHA-256 before unsafe deserialization
of the actual verified bytes. Old/raw and corrupt artifacts are compiled
fresh; this detects accidental corruption but cannot authenticate against
a malicious trusted same-effective-user writer. Writes
publish complete entries atomically relative to the admitted directory fd.
Uncertain admission disables disk-cache use (non-Unix hosts also compile
in memory). New cache directories/files use `0700`/`0600` subject to a
stricter process umask. An older cache directory with mode `0755` is ignored
until the trusted embedder secures it. This protects cache admission against
untrusted *other* Unix users under normal filesystem semantics; it does not
authenticate executable data against the same effective user or privileged
host, and those actors must remain trusted.

The exact private-cache/envelope regression passed 53/53 Rust unit tests,
2/2 fresh-process CLI cache tests, and 4/4 native deadline integration
tests. The CLI tests execute the real guest and produce `42` after
corrupting an expected cache payload, its envelope header, and substituting
old raw bytes; each time fresh compilation publishes a valid envelope.
A custom inaccessible/non-private cache, symbolic-link path and explicit
cache disable also execute correctly without modifying those cache paths.
A separate healthy custom absolute private-directory check produced a
9,722,296-byte mode-`0600` cache entry, then reused the same file inode and
modification time in a second fresh CLI process with exact payload SHA-256
and length verified. No untrusted artifact was executed in these tests.
