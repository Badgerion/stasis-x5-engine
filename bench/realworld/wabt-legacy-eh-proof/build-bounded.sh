#!/bin/sh
# Isolated bounded fixture proof, not linked into the Stasis runtime.
# Use an official WASI SDK and a separate checkout at exactly WABT 1.0.42.
set -eu
: "${WASI_SDK:?Select the official WASI SDK 35 first}"
[ "$#" -eq 2 ] || { echo 'usage: build-bounded.sh /path/to/wabt-1.0.42 /path/to/new-proof-output' >&2; exit 2; }
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
upstream=$(CDPATH= cd -- "$1" && pwd)
mkdir -p "$2"; build=$(CDPATH= cd -- "$2" && pwd)
[ "$upstream" != "$build" ] || { echo 'output must not equal upstream' >&2; exit 2; }
[ "$(git -C "$upstream" rev-parse HEAD)" = 'ff0ef7e0009402740c805a9744c09b05be063e48' ] || { echo 'unexpected WABT commit' >&2; exit 2; }
[ -z "$(git -C "$upstream" status --porcelain --untracked-files=no)" ] || { echo 'WABT tracked sources were modified' >&2; exit 2; }
# Patch an archive in a separate build directory, never the original upstream.
[ ! -e "$build/patched-upstream" ] || { echo 'Select a new output path' >&2; exit 2; }
mkdir -p "$build/patched-upstream" "$build/include/wabt" "$build/obj"
git -C "$upstream" archive HEAD | tar -xf - -C "$build/patched-upstream"
upstream="$build/patched-upstream"
patch --batch --forward -d "$upstream" -p1 < "$here/bounded/wabt-1.0.42-policy.patch"
python3 - "$upstream/src/config.h.in" "$build/include/wabt/config.h" <<'PY'
import re,sys
s=open(sys.argv[1]).read()
vals={'HAVE_ALLOCA_H':1,'HAVE_UNISTD_H':1,'HAVE_SNPRINTF':1,'HAVE_SSIZE_T':1,'HAVE_STRCASECMP':1,'HAVE_WIN32_VT100':0,'WABT_BIG_ENDIAN':0,'HAVE_OPENSSL_SHA_H':0,'COMPILER_IS_CLANG':1,'COMPILER_IS_GNU':0,'COMPILER_IS_MSVC':0,'WITH_EXCEPTIONS':0}
s=re.sub(r'^#cmakedefine01 (\w+)$',lambda m:f'#define {m[1]} {vals[m[1]]}',s,flags=re.M).replace('#cmakedefine WABT_VERSION_STRING "@WABT_VERSION_STRING@"','#define WABT_VERSION_STRING "1.0.42"').replace('#cmakedefine WABT_DEBUG @WABT_DEBUG@','/* release */').replace('@SIZEOF_SIZE_T@','4')
open(sys.argv[2],'w').write(s)
PY
cp "$here/bounded/fixture.mjs" "$here/bounded/proof.mjs" "$build/"
node "$build/fixture.mjs"
export WASI_SDK build upstream
printf '%s\n' binary-reader binary-reader-logging binary common config feature leb128 opcode shared-validator stream type-checker utf8 tracing ir interp/binary-reader-interp interp/interp interp/interp-util interp/istream | xargs -P2 -n1 sh -c '
  f=$1; "$WASI_SDK/bin/clang++" --target=wasm32-wasip1 -std=c++20 -O2 -DNDEBUG -fno-exceptions -I"$upstream/include" -I"$build/include" -c "$upstream/src/$f.cc" -o "$build/obj/$(basename "$f").o"
' sh
"$WASI_SDK/bin/clang" --target=wasm32-wasip1 -O2 -DNDEBUG -I"$upstream/include" -I"$build/include" -c "$upstream/src/opcode-code-table.c" -o "$build/obj/opcode-code-table.o"
"$WASI_SDK/bin/clang++" --target=wasm32-wasip1 -std=c++20 -O2 -DNDEBUG -fno-exceptions -I"$upstream/include" -I"$build/include" -I"$build" -c "$here/bounded/proof.cc" -o "$build/obj/proof.o"
"$WASI_SDK/bin/clang++" --target=wasm32-wasip1 -mexec-model=reactor -O2 -fno-exceptions "$build/obj/"*.o -Wl,-z,stack-size=2097152 -Wl,--initial-memory=16777216 -Wl,--max-memory=536870912 -Wl,--import-memory -Wl,--export-memory -o "$build/proof.wasm"
node "$build/proof.mjs" freeze
node "$build/proof.mjs" restore
