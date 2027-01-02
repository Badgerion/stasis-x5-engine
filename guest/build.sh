#!/bin/sh
# Rebuild assets/guest.wasm from vendored QuickJS plus shim.c.
# Requires wasi-sdk (https://github.com/WebAssembly/wasi-sdk), WASI_SDK env
# pointing at its root, or compatible wasi clang/clang++/llvm-ar and C++
# sysroot (CLANG, CLANGXX, AR).
set -eu
CLANG="${CLANG:-${WASI_SDK:?set WASI_SDK or CLANG}/bin/clang}"
export CLANG
cd "$(dirname "$0")/.."
root="$PWD"
nested_target="${STASIS_NESTED_TARGET_DIR:-$root/guest/nested-wasm/target}"
CARGO_TARGET_DIR="$nested_target" cargo build --locked --manifest-path guest/nested-wasm/Cargo.toml --release --target wasm32-wasip1
nested_lib="$nested_target/wasm32-wasip1/release/libstasis_nested_wasm.a"
wabt_lib=$(sh guest/wabt/build.sh)
"$CLANG" --target=wasm32-wasip1 -mexec-model=reactor -O2 -D__EMSCRIPTEN__ \
  -D_GNU_SOURCE -DSTASIS_WASM_STACK_CHECK -DCONFIG_VERSION='"2026-06-04"' -Iguest/quickjs \
  guest/shim.c guest/quickjs/quickjs.c guest/quickjs/cutils.c \
  guest/quickjs/libregexp.c guest/quickjs/libunicode.c guest/quickjs/dtoa.c \
  "$nested_lib" "$wabt_lib" -lc++ -lc++abi -lm -Wl,-z,stack-size=2097152 -Wl,--initial-memory=16777216 -Wl,--max-memory=2147483648 -Wl,--import-memory -Wl,--export-memory \
  -o assets/guest.wasm
ls -lh assets/guest.wasm
