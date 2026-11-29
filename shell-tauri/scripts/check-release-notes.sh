#!/usr/bin/env bash
# Checks the release notes of a version: each release needs
# publishing/release-notes/<version>.en.md and <version>.de.md in the format of
# publishing/release-notes/format-samples/README.md ("The rules"), and a release date, not TBD.
# Usage: check-release-notes.sh <strict|warn> [version]
# Without a version, the script reads it from shell-tauri/app/tauri.conf.json.
# strict (a public release): a problem stops the script with exit 1.
# warn (a test build): the script prints a warning and ends with exit 0.
# The checks are in check-release-notes.mjs, which its test runs over the format samples.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
# A relative path from the root: Node on Windows cannot read the /c/ form of Git Bash.
cd "$root"
exec node shell-tauri/scripts/check-release-notes.mjs "${1:-strict}" ${2:+"$2"}
