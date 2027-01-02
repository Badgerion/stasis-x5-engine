#!/bin/sh
# Reproducible pinned WABT interpreter/validation static library for wasm32-wasip1.
set -eu
: "${CLANG:?CLANG must be wasi-sdk clang}"; CLANGXX="${CLANGXX:-$(dirname "$CLANG")/clang++}"; AR="${AR:-$(dirname "$CLANG")/llvm-ar}"
cd "$(dirname "$0")"; here="$PWD"; target="${STASIS_WABT_TARGET_DIR:-$here/target}"; mkdir -p "$target/obj"
# Cache key is exact source/header content + compiler/version/product flags.
key=$({ "$CLANGXX" --version; find upstream -type f -print | sort | xargs sha256sum; sha256sum validation.cc build.sh; } | sha256sum | cut -d' ' -f1)
if [ -f "$target/libwabt-stasis.a" ] && [ "$(cat "$target/key" 2>/dev/null || true)" = "$key" ]; then printf '%s\n' "$target/libwabt-stasis.a"; exit 0; fi
export CLANGXX here target
printf '%s\n' binary-reader binary-reader-logging binary common config feature leb128 opcode shared-validator stream type-checker utf8 tracing ir interp/binary-reader-interp interp/interp interp/interp-util interp/istream | xargs -P2 -n1 sh -c '
 f=$1; "$CLANGXX" --target=wasm32-wasip1 -std=c++20 -O2 -DNDEBUG -fno-exceptions -I"$here/upstream/include" -c "$here/upstream/src/$f.cc" -o "$target/obj/$(basename "$f").o"
' sh
"$CLANG" --target=wasm32-wasip1 -O2 -DNDEBUG -I"$here/upstream/include" -c "$here/upstream/src/opcode-code-table.c" -o "$target/obj/opcode-code-table.o"
"$CLANGXX" --target=wasm32-wasip1 -std=c++20 -O2 -DNDEBUG -fno-exceptions -I"$here/upstream/include" -c "$here/validation.cc" -o "$target/obj/validation.o"
"$AR" rcs "$target/libwabt-stasis.a" "$target/obj/"*.o
printf '%s\n' "$key" > "$target/key"
printf '%s\n' "$target/libwabt-stasis.a"
