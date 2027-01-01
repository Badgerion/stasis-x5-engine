
### Sixth-wave native font JSON bridge correctness

The exact combined sixth candidate exposed a real allocator-dependent
boundary bug in the native WOFF2 bridge: valid fixture decoding after
several malformed rejections produced a QuickJS `SyntaxError: unexpected
data at the end` in `<stasis-font-instance>`. The font decoder output
was valid logical JSON, but its Rust boxed slice contained no owned trailing
NUL. QuickJS's JSON tokenizer reads the byte at the logical end and recognizes
EOF only if that byte is NUL. Earlier successful runs had zero-filled
adjacent allocation bytes by accident, not a valid buffer contract.

The native FFI now allocates one owned NUL byte after the returned logical
payload, and the corresponding free routine reconstructs the allocation with
checked logical length + 1. The C bridge checks that sentinel before invoking
the existing QuickJS JSON parser. No JSON syntax or rejection behavior was
relaxed. The Rust ABI unit verifies the logical payload and sentinel separately.
Regression coverage retains the original failing malformed→valid sequence,
repeats it several more times with different allocator history, and the
actual original Rubik URL benchmark rejects malformed fixtures separately in
both page and worker before loading the exact original successful font.
