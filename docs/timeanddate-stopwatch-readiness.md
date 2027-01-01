# Timeanddate actual stopwatch resumption

The anonymous public stopwatch at https://www.timeanddate.com/stopwatch/
now boots its original captured Vue 2.6.14 and stopwatch application
scripts on the current compatibility runtime. The prior generic probe
looked for a nonexistent #app wrapper and an exact Start text, although
the actual form is .stopwatch and its button contains a hidden countdown.
No stopwatch-specific runtime shim or application rewrite is necessary.

## Actual feature gate

Capture the genuine page and run separate processes:

    python3 bench/realworld/prepare.py stopwatch
    node bench/realworld/stopwatch-resume.mjs freeze
    node bench/realworld/stopwatch-resume.mjs restore

The same-source bounded native layout helper can be supplied through
STASIS_REALWORLD_NATIVE_LAYOUT_HELPER. A trusted host clock starts with
the actual epoch timestamp and advances by deterministic millisecond
intervals. The real initial anonymous public clock-synchronization GET
is allowed to calibrate the app before the stopwatch starts. The fixture
then refuses any later sync, unrelated ad logging, third-party requests
or writes in order to maintain the explicitly controlled test clock.

The unchanged actual stopwatch's real Start/Pause button is clicked
through the DOM. Its own Vue component state is read only for assertions;
the test does not alter it or substitute its own timekeeping algorithm.

| Actual action/state | Elapsed model and rendered duration |
| --- | --- |
| Initial genuine Vue stopwatch | 0 ms, 0:00:00:00.000 |
| Real Start; advance host clock 1,234 ms | 1,234 ms, 0:00:00:01.234 |
| Cold restore after a 2,000 ms suspended interval; before tick | Exact original form/component/button/display identities and retained 1,234 ms |
| First resumed actual runtime tick | 3,234 ms, 0:00:00:03.234 |
| Real Pause; advance another 1,000 ms | Remains 3,234 ms |
| Real Start/Resume; advance another 1,000 ms | 4,234 ms, 0:00:00:04.234 |

The same-source compact native layout run passed both phases on
January 1, 2027. Snapshot: 3,657,937 bytes; fresh-process restore:
1,301 ms under concurrent load; process 7 to process 6. The actual
stopwatch emitted no console errors/warnings. Independent inspection of
the captured snapshot found one unrelated prebid advertising
initialization rejection, not a stopwatch error; the strict gate
recognizes that exact ad module class and rejects unexpected application
rejections. Ad functionality is not part of this test.

Captured original scripts (not redistributed):

| Source filename | Bytes | SHA-256 |
| --- | ---: | --- |
| wcommon_v92.js | 60,576 | dd213bbd05d5aaffaf4b12ec347a876900e7a868ae75d8a47f6c9b7c469bbb8a |
| vue.min.js | 94,151 | 9174c425c445377df4562ad9165ea08fdf9433a808296d7de5f619791df10e17 |
| page_stopwatch_v14.js | 104,071 | 1b4e796a82587c0bc80e8cfbbe58d643f436aa5f3e07f7d4f2097ffa52740c5a |

This is a scoped genuine stopwatch timing/pause/resume proof, including
wall time passed during suspension. It does not assert sound playback,
notifications, account features, export or full site parity.

The final stricter gate also passed using the default packaged portable
layout provider, without a native helper: a 3,658,309-byte snapshot,
601 ms observed restore, separate process 15 to process 6, and the
identical 1,234 → 3,234 → paused 3,234 → resumed 4,234 ms sequence.
There was exactly one expected advertising rejection before freeze and
zero new rejections or console errors on restore.
