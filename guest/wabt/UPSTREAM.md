# Experimental nested legacy Wasm validator/interpreter candidate

Pinned upstream WebAssembly Binary Toolkit (WABT) 1.0.42, commit
`ff0ef7e0009402740c805a9744c09b05be063e48`:
https://github.com/WebAssembly/wabt/tree/ff0ef7e0009402740c805a9744c09b05be063e48

The `upstream/` subtree contains the Apache-2.0 LICENSE, upstream interpreter
and validator translation units necessary for an embedded WASI build and
headers (not upstream command line tools or tests). `config.h` is generated
from its checked-in `src/config.h.in` for the pinned wasm32-wasip1 target:
Clang, little endian, 32-bit size_t, release, no C++ host exceptions.
The files other than generated config are unchanged in this validation-only
increment. The separate bounded experiment patch lives in the bench proof;
it is not silently active in this profile. The normal Wasmi runtime stays the
only backend for instantiation until the alternate native ABI is reviewed.

The separately admitted execution candidate applies a narrow, documented
resource/exception and bounded storage patch to four upstream interpreter
files (`interp.h`, `interp-inl.h`, `interp.cc`, `istream.h`). It builds on the fixture-only proof patch, with
aggregate object/frame limits, an uncaught-host-exception callback, actual
legacy unwind fuel, physical memory/table growth bounds, native successful-growth generation,
weighted bulk operations, and a validated bytecode reserve estimate. The WABT interpreter remains the sole implementer of Wasm
control flow and catch semantics. `validation.cc` hosts the generic numeric,
imported memory, table/reference/global and exception-token bridge to C.
The profile requires a distinct execution authorization and 768 MiB outer
memory admission. This is an experimental backend under verification, not a
replacement of ordinary Wasmi or a claim of complete browser parity.
