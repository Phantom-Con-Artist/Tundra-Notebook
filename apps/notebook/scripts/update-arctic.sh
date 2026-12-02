#!/usr/bin/env bash
# Build the conversion engine and copy it into Tundra.
# Usage: scripts/update-arctic.sh "/path/to/Arctic Conversion Engine"
set -euo pipefail
engine="$(cd "$1" && pwd)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/resources/arctic"
if [ -n "$(git -C "$engine" status --porcelain -- crates)" ]; then
  echo "Commit the engine first, so that its version can be named." >&2
  exit 1
fi
# Panic messages hold source paths; they should not name anyone's home folder
flags=(--cfg 'getrandom_backend="wasm_js"' "--remap-path-prefix=$HOME/.cargo=/cargo" "--remap-path-prefix=$(rustc --print sysroot)=/rust" "--remap-path-prefix=$engine=/arctic")
# Paths may hold spaces, so cargo gets the flags apart by unit separators
export CARGO_ENCODED_RUSTFLAGS="$(IFS=$'\x1f'; echo "${flags[*]}")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$engine"
cargo build -p arctic-wasm --target wasm32-unknown-unknown --release --target-dir "$work/target"
wasm-bindgen "$work/target/wasm32-unknown-unknown/release/arctic_wasm.wasm" --target nodejs --out-dir "$work/out"
cp "$work/out/arctic_wasm.js" "$work/out/arctic_wasm_bg.wasm" "$here/"
printf '{"type":"commonjs"}\n' > "$here/package.json"
git -C "$engine" rev-parse HEAD > "$here/VERSION"
