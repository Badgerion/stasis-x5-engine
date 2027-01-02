# Exact final-data original VS Code Web scratch/cold proof

Runtime frozen at 4f124c57c54177c3eabcf04ede012d69e4213293, guest SHA256
2e44a092d11825633f19f393604de1118fc256f85ce322e9c355e19d0aee1f25.
Actual original deployed 26,828,547-byte workbench SHA256
397bb01437179c43f3bf930eb158c07cb38877afe9a42014a0a0ecccd19a0d4d.
Exact HTML/CSS/derived manifest and public companion source hashes enforced.
Both OS processes exit 0, unchanged 480 s external diagnostics and
explicit 512 MiB guest memory cap. No fabricated UI, source modification,
host clipboard, real user files, or remote writes.

All six original entry scripts succeeded; native compiler returned in
43.557s. Genuine original workbench.action.files.newUntitledFile and
type commands create a scratch file and enter "stasis first edit".
At tick45 exact rendered tab and single view line were that text, actual
native editor geometry922×679 and view756×679. Page browser title was
still empty and recorded, not treated as editor model.

Independent model verification: original selectAll command, send a
cancelable DOM copy event to actual focused editor input, record only
original handler's writes to test-owned clipboardData. This traverses
Monaco's genuine viewModel source-copy function rather than reading
DOM text. Original default prevention, text/plain exact text,
application/vnd.code.copymetadata and vscode-editor-data all observed.
Original cursorEnd then returns caret to end. Actual editor object is
enrolled in snapshot and identity checked.

Freeze PID32; 484,900,864B guest; full snapshot 74,227,506B,
SHA256 2c2b744893c05140b630a414a80e362796c4d052a9357a3d4b7a992234381685,
guest image SHA256 f5170d147a86ba9842a55f586bcc7546a555714d47ecc86a57b24aecdb984009.
Freeze cost16.905s. Fresh OS PID6 restore8.683s; exact prior tab,
rendered line, native geometry, browser title, editor identity and
independently read model. Zero cold source compilations or network
requests. Actual second original type command appends " + cold".
Tick10 real rendered single line and tab exactly
"stasis first edit + cold"; independent copy probe same text, same
editor object, editor922×685 and view756×685. Actual browser title now
"● stasis first edit + cold • Untitled-1 - Workspace - Visual Studio Code".
Zero unhandled rejections or guest interruptions in either process.
Result ORIGINAL_VSCODE_UNTITLED_SCRATCH_COLD_RESTORE_PASS.

Performance separately observed: native36 calls114.636s initial,
16 calls27.178s after restore; ticks28/43/45 55.580/138.932/144.917s
under concurrent tests; cold tick10 93.563s. This proves exact
application/model/visible cold continuation, not general browser
parity, extensions, or production latency. No capture/snapshot committed.
Preceding 7264376 and 7824463 runtime gates independently passed too.
