# Bounded worker graphics enrollment

The exact integrated stage-four worker WebGL tests failed before any draw or
worker code ran: the native ordinary worker bootstrap rejected the **combined
trusted source** as exceeding its existing 256 KiB limit. The optional shader
and WebGL implementation has grown as genuine resource APIs were added.

The engine now enrolls one immutable graphics source during the main trusted
host-selected bootstrap and immediately removes the installer. Enrollment is
native, main-context-only, before any worker, one-time, with a separate 256 KiB
UTF-8 cap and NUL rejection. Only main-owned dedicated workers evaluate it,
after the existing core worker bootstrap and before Intl/entry execution.
The separate parse phase avoids an extra concatenated source for each worker;
the existing 256 KiB ordinary worker bootstrap, 8 MiB worker entry, queue,
realm, frame and network limits remain unchanged. Frame-owned workers retain
their non-graphics scope; the native sample-color capability is removed before
application execution in every worker. No app code is altered, and host
bootstrap/guest fingerprints still distinguish the explicitly opted-in image.

## Exact integrated proof

On the hardened combined stage-four source (base `0e4d6e6`), source
`417c59c` and rebuilt guest `8b2eb3c`:

- `guest.wasm` SHA256 `2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25`
- `workers.js` SHA256 `dc0cfad4b9979851ddf30a31031a96202a4ede09676e45a2ab5ac6a340a73371`
- unchanged original worker WebGL and transferred ImageBitmap tests pass,
  including genuine colored framebuffer pixels after cold process restore;
  one additional isolation/cap assertion passes (3/3).
- exact broader matrix 30/30 PASS, 0 skip/fail, 77.074s: base snapshots,
  frame-data, frame-workers, native raster, WebGL resources/state/workers.
  The original hard 16 MiB bootstrap and three-tenant lease tests both pass:
  each measured 16,777,216 allocated bytes, six hits, one retained instance.

No native host-target was used for the tests. The full Rust suite remains the
integrator's separate verification gate.
