#!/usr/bin/env bash
# The uv that the portable zips carry, so they need nothing installed. Pinned to the version
# Tundra was tested with; checked against the checksums uv publishes. Into vendor/uv (ignored by git).
set -euo pipefail
VERSION="${UV_VERSION:-0.12.21}"
cd "$(dirname "$0")/.."
OUT=vendor/uv
BASE="https://github.com/astral-sh/uv/releases/download/$VERSION"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

fetch() { # asset, then the folder it goes to
  curl -fsSL -o "$WORK/$1" "$BASE/$1"
  curl -fsSL -o "$WORK/$1.sha256" "$BASE/$1.sha256"
  (cd "$WORK" && sha256sum -c "$1.sha256" >/dev/null) || { echo "Checksum of $1 does not match" >&2; exit 1; }
  mkdir -p "$OUT/$2"
}

fetch "uv-x86_64-unknown-linux-gnu.tar.gz" linux
tar -xzf "$WORK/uv-x86_64-unknown-linux-gnu.tar.gz" -C "$WORK"
install -m 755 "$WORK/uv-x86_64-unknown-linux-gnu/uv" "$OUT/linux/uv"

fetch "uv-x86_64-pc-windows-msvc.zip" win
(cd "$WORK" && unzip -oq "uv-x86_64-pc-windows-msvc.zip" -d win)
cp "$WORK/win/uv.exe" "$OUT/win/uv.exe"

echo "uv $VERSION in $OUT: $("$OUT/linux/uv" --version)"
