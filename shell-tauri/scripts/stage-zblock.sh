#!/usr/bin/env bash
# Builds zblock and puts it where Tauri's externalBin expects it:
# shell-tauri/app/binaries/zblock-<target triple>[.exe]. A bundle build then adds
#   --config '{"bundle":{"externalBin":["binaries/zblock"]}}'
# and the installer and packages ship zblock next to the app (ARCHITECTURE.md 18.7).
# The plain app build does not need it, so the main config does not name it.
# Usage: stage-zblock.sh <debug|release> [<target triple> | universal-apple-darwin]
set -euo pipefail
profile="$1"
target="${2:-}"
here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
target_dir="${CARGO_TARGET_DIR:-$here/target}"
flag=""
[ "$profile" = release ] && flag="--release"
mkdir -p app/binaries

build_one() {
  local triple="$1"
  if [ -n "$triple" ]; then
    cargo build --locked -p zblock $flag --target "$triple"
    echo "$target_dir/$triple/$profile/zblock"
  else
    cargo build --locked -p zblock $flag
    echo "$target_dir/$profile/zblock"
  fi
}

host="$(rustc -vV | sed -n 's/^host: //p')"
if [ "$target" = universal-apple-darwin ]; then
  a="$(build_one aarch64-apple-darwin | tail -1)"
  b="$(build_one x86_64-apple-darwin | tail -1)"
  lipo -create -output app/binaries/zblock-universal-apple-darwin "$a" "$b"
  # Tauri builds the app once for each architecture first, and each of those builds checks
  # the externalBin under its own target triple. The bundle then takes the universal file.
  cp "$a" app/binaries/zblock-aarch64-apple-darwin
  cp "$b" app/binaries/zblock-x86_64-apple-darwin
  echo "stage-zblock: app/binaries/zblock-{universal,aarch64,x86_64}-apple-darwin"
  exit 0
fi
triple="${target:-$host}"
out="$(build_one "$target" | tail -1)"
ext=""
case "$triple" in *windows*) ext=".exe" ;; esac
cp "$out$ext" "app/binaries/zblock-$triple$ext"
echo "stage-zblock: app/binaries/zblock-$triple$ext"
