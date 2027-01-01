# Exact seventh candidate: prior deployed-app regressions

These runs use the unchanged fixed seventh candidate
`f5688794f479521c5428326f30616a457e8e9516`, packaged guest WASM
SHA-256 `010f3640a171a9b00e4130ef1eb243fcebbb50d4ee931023fb4ca08dd6c4d4b7`,
portable native layout WASM SHA-256
`6fffdc8300a7591ff5e588a1fba61e9d126564449d61e19a214c670a3c829278`.
All reported snapshots use guest-image fingerprint
`c9971cdff504e64f87fc06a32a4e26f4b3ac6f78a00c9bb3c43af4c7bb7545a6`.
Original authorized public captures were copied byte-for-byte from the
prior real-app matrix, without copying any old snapshot or result. The
package's default portable native provider was used; no external layout
helper, page script substitution or network refetch.

## Actual MDN apps: four fresh-process passes

Each freeze/restore phase was a separate Node process with a 120 s
wall bound and the original cached input files.

| Actual MDN gate | Freeze → restore PID | Snapshot bytes | Cold restore | Result |
| --- | --- | ---: | ---: | --- |
| Dedicated worker multiplication | 7 → 16 | 1,664,708 | 827 ms | FEATURE_PASS |
| IndexedDB notes | 25 → 34 | 1,755,748 | 1,783 ms | FEATURE_PASS |
| MessagePort opaque srcdoc mapping | 43 → 52 | 2,107,446 | 4,091 ms | MDN_CHANNEL_TRANSFER_PASS |
| Exact external iframe URL and MessagePort | 61 → 70 | 2,129,989 | 3,329 ms | MDN_EXTERNAL_IFRAME_CHANNEL_PASS |

The original multiplication worker script delivered 6, then the queued
42 after cold restore, then 72 through a new change event, with no worker
script reload or network request. The actual notes app committed alpha,
froze with beta pending, completed beta after cold, clicked the real
alpha delete button, and read IndexedDB itself to confirm only beta
remained. Both message-channel demos retained their real parent button
and child list references; queued messages delivered once in FIFO order
and a new click appended a third message. The external iframe also
retained its real WindowProxy, URL and loaded child, resolved the
authorized child URL once initially and had zero resolver calls on cold.
The separate srcdoc gate explicitly uses the original scripts with a
host sandboxed-srcdoc mapping, not general external navigation.

Full snapshot SHA-256:

- Worker: `a594bd550418d7679677f12a028a89b6f2c2d8c7957d356bc11df20e6d8c8dd9`
- IndexedDB: `34a7b84e69926977a31816fc41d8510b0804507403c760cc15598b728ffdbcf7`
- Srcdoc channel: `5cc7c50e9b4e26e76d149b57592f0ba53488fae432d0600730a0230a414bea49`
- External channel: `9ff9862b38acbe00d4131a44ba436f1db849a1af5d684c8175b3aa43fdd66132`

Original cached source SHA-256 values:

| Capture | File | SHA-256 |
| --- | --- | --- |
| Worker | index.html | `0f0f432f575189fa57c4083f1d0459648f7256e4067fe8e8d96a0797037fa4a4` |
| Worker | main.js | `953de6756753143e495bb2a691ced61a944f552ec40b40bf80b8da0a722090ff` |
| Worker | worker.js | `a8569750722c3d7d5f40af590092875f52f681055017cf66bd4d75fc94238b74` |
| Worker | style.css | `b7bd43ad42d81af8359a3e63913bf02544983dfb36e06ce8f2f9fe953bfe7689` |
| IndexedDB | index.html | `984f6d2d1d5a60d0e362d8e99ba8c5017a07786af6418d19a57a3451b275cdce` |
| IndexedDB | index.js | `31563079906327c3f30838e010dbaf751eb5f3c689675b9f72edbcfeb0551231` |
| IndexedDB | style.css | `93115e3cb5a55e1d6e82f57cda54a685ba22b1a4943549524ff6c45043ef00ca` |
| Both channels | index.html | `b75c528e1dfb07babffbbdc27e8c549e04d713ef2bf80ae440fb0b946e7ab817` |
| Both channels | page2.html | `f8e9997c79225df8718da0bdec9b751989633b00180540eb87be53402972e5e2` |
| Both channels | style.css | `b1dea280bdbd55aa35d2dc935866a07c32905b82377048b57cdb408b291940ec` |
| External channel | page2.html.headers | `6bf7d99b1b4abd562d1a730c41103b8014410ce46cbd93c04389df5627132c89` |

## Actual Desmos plotted pixels and cold continuation: GRAPH_RENDER_PASS

The exact same original Desmos capture as the prior graph gate was used:
HTML + serialized entry scripts + styles combined SHA-256
`8704dfa4112edfcc4e1a749a33a9ee0437e0ed906fd5b47c3640c9b243091f16`.
Raw captured HTML SHA-256
`cc623ca53a2cebe838c5966cd9a56a9b360f442b135cdcdd3f066bc3ba1b6f0c`.
The two local captured module-file content hashes are
`d0f7b0d20d98610791c756265a0885f80b58e83936c338f85dd743dbae44bc9b`
and `ed463e9b73b22f8f70d50e448f04ffccd0203e0cdda306f23e9a08eb58204581`.
No application script substitution or HTTP fetch; the ordinary bundled
host module resolver supplied only the original authorized captured
same-origin resource. Each phase ran in a separate Node process with a
600 s outer bound, and the existing bounded strict graph probe was
unchanged.

The genuine calculator initially painted its 864×754 grid with bitmap
hash 544794517, no red or green pixels. Its actual
`Calc.setExpression` and arithmetic worker computed the red
`y=x^2` in 15 cooperative ticks. The actual Canvas 2D bitmap contained
2,066 red pixels, no green pixels, hash 2896695567, and hits in all
seven mathematically expected parabola neighborhoods; the expression
analysis was graphable and error-free. Freeze PID 8, 20,525,966
serialized bytes, 106,102,784 guest linear-memory bytes, 19,133 ms
snapshot compression under shared load, one captured source resolver
read, zero blocked requests and no unhandled rejections. Full snapshot
SHA-256
`115bd0a8da646792c9716c78502bafdaec7aad33bab1b024580fb56c7263e86f`.

Fresh PID 17 restored in 3,695 ms. Before advancing any clock, loading
scripts, ticking, or editing, the complete graph state and pixel hash
matched the freeze state exactly; original calculator, canvas and
context object identities remained identical. The original public
calculator interaction then added green `y=x+1`; after seven bounded
cooperative ticks the actual bitmap contained 2,049 red and 2,262
green pixels, hash 607881684, with all seven red parabola and all seven
green line mathematical neighborhoods hit. Both original expression
IDs, colors, and analyses matched, and no error or unhandled rejection,
new source resolution, or blocked network request occurred. The exact
result was `GRAPH_RENDER_PASS`, identical pixel hashes to the
previous exact-capture proof. This is real plot painting and cold
continuation, not a full browser or universal startup-time claim.
