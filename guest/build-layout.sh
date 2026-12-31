#!/usr/bin/env sh
set -eu
root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$root"
cargo build --release -p stasis-layout-wasm --target wasm32-unknown-unknown
target="${CARGO_TARGET_DIR:-target}"
cp "$target/wasm32-unknown-unknown/release/stasis_layout_wasm.wasm" assets/layout.wasm
