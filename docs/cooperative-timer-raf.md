# Relative RAF timestamps and bounded main-page timer task checkpoints

## Actual original application evidence

The exact original VS Code workbench demonstrates two independent defects.
The real animation scheduler stores a callback's requestAnimationFrame
timestamp, computes a next-frame deadline, and compares that deadline
to `performance.now()`. Old main/iframe RAF passed host epoch
`__stasisNow()` instead of the realm's relative monotonic timestamp.
The resulting next-frame delay can be decades, although a second actual
model edit succeeds. An exact earlier cold process restored the real
Untitled editor, its DOM identity and first rendered line, and a real
`type` command updated its tab/title, but the visible line stayed stale.

The exact integrated stage3 diagnostic also observed at least 40 main
timers due together before startup tick 29. Old
`__stasisRunTimers` executed all due callbacks inside one outer JS
evaluation, consuming one fixed QuickJS interrupt allowance; after
interruption 216 timers remained. This is a task/checkpoint issue, not
a justification to raise the instruction limit. Original app editor
geometry and first rendered text were genuine; no browser layout stub.

## Generic fixes

RAF source `3be44e92ccdade254b6988f7435b10f3de1e5bbb` pins the realm-local
internal monotonic timing primitive shared by Performance, validates
callability, and supplies a shared relative timestamp for callbacks
within one cooperative frame. Main and native iframe realms share
this implementation; dedicated workers already used relative timestamps.
Snapshot restoration retains the actual timing origin and monotonic
clock.

Timer source `0da5aae5b446b30459bc9ada5ca002618cd9c34f` captures a single
clock cutoff and ordered due-ID snapshot, with a conservative maximum
16 tasks per host tick; excess tasks and newly created tasks remain
queued. Main-page Node and Rust hosts execute each selected timer
through a separate bounded JS evaluation, so Promise jobs run between
actual tasks. Canceled IDs are skipped, intervals advance from the
same captured cutoff/current clock rule, and errors propagate before
remaining tasks or the normal pump chain. No increase to existing
per-task QuickJS fuel, job, stack, memory, outer Rust deadline or
Node session deadline. The existing port-vs-other choice is reserved
before timer delivery; the normal worker, port, frame, crypto and IDB
pumps still run once per host tick, with timer work included in
fairness decisions but not counted twice. IDB closes its prior active
request window before unrelated timers.

The native frame/legacy direct guest timer fallback retains a bounded
batch; this stage does not claim distinct host checkpoints for every
nested frame timer or exhaustive browser event-loop parity.

## Verified focused package regression

Exact combined phase-corrected checkout `7ef5fa0` includes the pinned root
stage3 native guest SHA `731eee558dcb06c5fcce1316ba47184b86703fae65b6901554d68edc6e485df5`,
both source fixes, and bootstrap phase correction `6dde1d32` (no initial
memory-size expectation weakened).

```sh
node --test --test-concurrency=2 \
  --test-name-pattern='snapshot header|cooperative tick|bounded timer task|timer error|timer task checkpoints|window RAF|isolated frame RAF|dedicated worker frame' \
  test/engine.test.mjs test/timing-resume.test.mjs test/worker-raf-resume.test.mjs
```

**8/8 passed**, including original 16 MiB snapshot memory assertion,
nested zero-delay/RAF deferral and corrected browser task microtask
order, 16-task cap and cold pending continuation, strict error
propagation, port fairness, genuine recurring window relative-frame
scheduler with epoch clock, time rollback and separate OS process
cold restore, isolated iframe own time origin across restore, and
independent dedicated worker RAF cold regression. Node-focused source
tests without phase fix also passed; pre-fix 17,367,040-byte boot-memory
regression was reproduced on the exact unmodified root guest, not
introduced by RAF.

Rust counterpart tests for bounded tasks, error propagation, port
fairness, and relative recurring RAF cold restore are included in
`crates/stasis-x5-engine/tests/timer_checkpoints.rs`; independent
Rust execution was paused to avoid the root's shared build target.
The final integrated Rust result and actual strict original-workbench
scratch freeze/restore gate remain separate required proof.

## Strict original workbench attempt with the two fixes (pre-phase)

Frozen source `0da5aae5b446b30459bc9ada5ca002618cd9c34f` (root stage3
artifact plus RAF and separate timer task fixes, before the independent
bootstrap phase correction). Runtime guest wasm remains `731eee558dcb…`;
modified JS assets SHA-256: guest.js
`b4a7aff6dbaa9762497920bc64d65ac31ec3607014604e1f9a3911a5111b342c`,
timing.js `1bd724208fdf8d9ae56d07b9d6620a42af24c5dac842f140a501d00365fa3aff`,
workers.js `be8a561596372bf83118ac456b8c065c82d20ee256d2412c8dacbd54df0804d2`,
crypto.js `0bf44047016a26a02b9940ee73b5a7bcd835bccdfa66626f07be897eb55d1db0`,
indexeddb.js `724fc38848b70c70facacc8654e89e2ffda0c7c17f2938c683b3966211c4cf81`.

Exact original 26.8 MB deployed source, HTML, scripts, CSS and pinned
static modules verified; natural app command path; no Array.every
instrumentation, no synthetic DOM/model changes. Same 512 MiB guest cap
and existing poll budgets. Under concurrent build/test CPU activity,
native compiler returned at 65.732s and original six scripts succeeded.
Tick28 completed in 68.890s; actual 514-node workbench mounted and native
untitled editor command fulfilled. Unlike prior aggregate interruption
at tick29, the original application progressed cleanly through tick42.
Real editor geometry was present, and timer backlog fell 296→226→157
over observed checkpoints. At tick43 the same optional telemetry module
was explicitly refused and the real layout provider continued running.
The 300-second external diagnostic cutoff exited 124 while still in
tick43, after 20 observed provider calls (70.181s cumulative). No guest
tick interruption or unhandled rejection observed prior to cutoff.
No rendered line or snapshot/restore pass is claimed in this attempt.
CPU-contention-controlled exact final-artifact replay remains required;
do not conflate external wall cutoff with a raised guest instruction
limit or verified application success.

## Affected subsystem regression

On the same phase-corrected source, a focused concurrency-one regression
selection of the existing package tests passed **11/11**, covering:

- BroadcastChannel queued clone and cold delivery;
- actual pending digest queue and fresh OS-process continuation;
- frame-owned worker FIFO/microtask pressure without unrelated timers;
- IDB pending upgrade and staged rollback across snapshots;
- MessagePort alternation with timers, starvation guard, frame+IDB pump;
- main worker pressure FIFO, recurring producers, and full-inbox relief
  before due main timer producers.

This is in addition to the eight direct timing/task/header tests. The
independent source checkout's full pre-phase test had two unrelated
failures: the reproduced pre-phase boot-memory regression, now corrected
and verified, and a missing Preact node_modules fixture. All actual
timing tests and the 100-cycle DOM identity test in that run passed.

## Trusted timer-admission serialization

The stage-four worker authority regression deliberately installs
`Array.prototype.toJSON` to forge a native callback's arguments. This exposed
a separate path: the admitted timer-ID array was serialized with the page's
inherited hook, causing the trusted host tick to reject its batch. The
admission record and its genuine Array now have null prototypes; the latter
uses the bootstrap-captured `Object.setPrototypeOf`. Native eval and error
envelopes also use null prototypes, so an inherited `Object.prototype.toJSON`
cannot replace the host transport envelope. Node and Rust retain the same
bounded 16-ID validation, per-task checkpoints, ordering and clock cutoff.
Application values retain ordinary JSON serialization semantics.

Exact guest SHA-256 `0accfb509dfc353d8961a936a74b52f93166e74066745785cffc9fc1197dbb04`,
bootstrap `c5b4dec3a466aeee657e687c5f912ceace88d2c35df72cee7e2aaa4981017a7a`.
Five focused Node tests passed, including the unmodified cross-origin classic
worker authority test and a new regression with both Array and Object
prototype hooks across microtasks and cold restoration. The two budget gates
also passed: explicit 16 MiB capped startup and the original three-tenant
frame-worker pool (all 16 MiB, retained 16 MiB, six hits).
All four native Rust timer checkpoint tests passed, including the new
prototype-poisoning regression, on an isolated release target.
