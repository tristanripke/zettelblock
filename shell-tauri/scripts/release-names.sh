#!/usr/bin/env bash
# Copies the Tauri outputs of one platform to the fixed release names of
# ARCHITECTURE.md 18.7 (zettelblock.app links to download.zettelblock.app/<name>).
# Usage: release-names.sh <windows|macos|linux> <tauri bundle folder> <out folder>
# Each name needs exactly one match. Otherwise the script stops, so a wrong name
# never reaches a release.
set -euo pipefail
platform="$1"
bundle="$2"
out="$3"
mkdir -p "$out"

# One file that matches the pattern, copied to the fixed name.
take() {
  local pattern="$1" name="$2"
  local matches=()
  shopt -s nullglob
  # shellcheck disable=SC2206
  matches=($bundle/$pattern)
  shopt -u nullglob
  if [ "${#matches[@]}" -ne 1 ]; then
    echo "release-names: $name needs exactly one match of $bundle/$pattern, found ${#matches[@]}" >&2
    exit 1
  fi
  cp "${matches[0]}" "$out/$name"
  echo "release-names: ${matches[0]#"$bundle"/} -> $name"
}

case "$platform" in
  windows)
    take "nsis/*-setup.exe" "Zettelblock-Setup-x64.exe"
    ;;
  macos)
    take "dmg/*.dmg" "Zettelblock-universal.dmg"
    # The update file (ARCHITECTURE.md 18.8): the app folder in a .tar.gz. The updater
    # drops the first part of each path, so Zettelblock.app/ must be that part, with no
    # "./" and no AppleDouble "._" files (COPYFILE_DISABLE). It holds the signed app of the bundle step.
    if [ ! -d "$bundle/macos/Zettelblock.app" ]; then
      echo "release-names: $bundle/macos/Zettelblock.app is missing" >&2
      exit 1
    fi
    COPYFILE_DISABLE=1 tar -czf "$out/Zettelblock-universal.app.tar.gz" -C "$bundle/macos" Zettelblock.app
    echo "release-names: macos/Zettelblock.app -> Zettelblock-universal.app.tar.gz"
    ;;
  linux)
    # Linux ships as .deb and .rpm.
    take "deb/*.deb" "zettelblock_amd64.deb"
    take "rpm/*.rpm" "zettelblock-x86_64.rpm"
    ;;
  *)
    echo "release-names: unknown platform $platform" >&2
    exit 1
    ;;
esac
