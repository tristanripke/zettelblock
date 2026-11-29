"""Makes latest.json for the updater from the .sig files (ARCHITECTURE.md 18.8).

The update files are signed with `tauri signer sign
--app-version <version>`. This script only reads the .sig files: it never sees a key.
It refuses a signature that names another version or no version (the app has
requireSignedVersion), or that comes from another key than the one in tauri.conf.json.
A wrong latest.json would break the update for every user, so every problem stops it.

Usage:
  python shell-tauri/scripts/make-latest-json.py --version 1.0.0 --dir <folder> [--out <file>]

The folder holds the update files under their fixed names (release-names.sh) with a
.sig next to each. Files that are missing are left out, with a note.
"""
import argparse
import base64
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BASE = "https://update.zettelblock.app/files"

# Fixed name -> the updater targets that name it. A .deb or .rpm copy looks up
# "linux-x86_64-deb" or "linux-x86_64-rpm" first (the bundler marks the bundle type in the
# program), then "linux-x86_64". Those copies only learn of the new version and show a
# download link: the app never installs a package. 1.0 ships no AppImage, so no file
# takes the plain "linux-x86_64", and an AppImage in the folder is not named.
FILES = {
    "Zettelblock-Setup-x64.exe": ["windows-x86_64"],
    "Zettelblock-universal.app.tar.gz": ["darwin-aarch64", "darwin-x86_64"],
    "zettelblock_amd64.deb": ["linux-x86_64-deb"],
    "zettelblock-x86_64.rpm": ["linux-x86_64-rpm"],
}


class Problem(Exception):
    pass


def key_id_of(blob_b64):
    """The 8-byte key id of a minisign public key or signature line."""
    raw = base64.b64decode(blob_b64)
    if len(raw) < 10:
        raise Problem("a key or signature line is too short")
    return raw[2:10]


def pubkey_key_id(pubkey_b64):
    text = base64.b64decode(pubkey_b64).decode("utf-8")
    lines = [line for line in text.splitlines() if line and not line.startswith("untrusted comment:")]
    return key_id_of(lines[0])


def read_signature(path, version, key_id):
    sig_b64 = open(path, encoding="utf-8").read().strip()
    try:
        text = base64.b64decode(sig_b64).decode("utf-8")
    except Exception as e:
        raise Problem(f"{os.path.basename(path)} is not a signature file of tauri signer sign ({e})")
    lines = text.splitlines()
    if len(lines) < 3 or not lines[2].startswith("trusted comment:"):
        raise Problem(f"{os.path.basename(path)} has no trusted comment")
    if key_id_of(lines[1]) != key_id:
        raise Problem(f"{os.path.basename(path)} is signed with another key than the one in tauri.conf.json")
    signed = re.search(r"(?:^|\t)version:(\S+)", lines[2])
    if not signed:
        raise Problem(f"{os.path.basename(path)} names no version: sign it again with --app-version {version}")
    if signed.group(1) != version:
        raise Problem(f"{os.path.basename(path)} is signed for version {signed.group(1)}, not {version}")
    return sig_b64


def notes(version, lang, notes_dir=None):
    path = os.path.join(notes_dir or os.path.join(ROOT, "publishing", "release-notes"), f"{version}.{lang}.md")
    if not os.path.isfile(path):
        raise Problem(f"publishing/release-notes/{version}.{lang}.md is missing")
    text = open(path, encoding="utf-8").read().replace("\r\n", "\n")
    parts = text.split("\n---\n", 1) if text.startswith("---\n") else None
    if not parts:
        raise Problem(f"publishing/release-notes/{version}.{lang}.md has no front matter")
    front, body = parts[0][4:], parts[1].strip()
    date = re.search(r"^date:\s*(\d{4}-\d{2}-\d{2})\s*$", front, re.M)
    if not body:
        raise Problem(f"publishing/release-notes/{version}.{lang}.md has no text")
    return body, (date.group(1) if date else None)


def make(version, folder, pubkey_b64, base=BASE, notes_dir=None):
    key_id = pubkey_key_id(pubkey_b64)
    platforms, left_out = {}, []
    for name, targets in FILES.items():
        file, sig = os.path.join(folder, name), os.path.join(folder, name + ".sig")
        if not os.path.isfile(file) or not os.path.isfile(sig):
            left_out.append(name)
            continue
        signature = read_signature(sig, version, key_id)
        for target in targets:
            platforms[target] = {"signature": signature, "url": f"{base}/{version}/{name}"}
    if not platforms:
        raise Problem(f"no signed update file in {folder}")
    en, date = notes(version, "en", notes_dir)
    de, _ = notes(version, "de", notes_dir)
    if not date:
        raise Problem(f"publishing/release-notes/{version}.en.md needs date: YYYY-MM-DD")
    manifest = {"version": version, "notes": en, "notes_de": de, "pub_date": f"{date}T00:00:00Z", "platforms": platforms}
    return manifest, left_out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", required=True)
    ap.add_argument("--dir", required=True)
    ap.add_argument("--out", default="latest.json")
    ap.add_argument("--pubkey", help="for tests only: a public key in place of the one in tauri.conf.json")
    ap.add_argument("--notes-dir", help="for tests only: a folder in place of publishing/release-notes")
    args = ap.parse_args()
    conf = json.load(open(os.path.join(ROOT, "shell-tauri", "app", "tauri.conf.json"), encoding="utf-8"))
    pubkey = args.pubkey or conf["plugins"]["updater"]["pubkey"]
    try:
        manifest, left_out = make(args.version, args.dir, pubkey, notes_dir=args.notes_dir)
    except Problem as e:
        sys.exit(f"make-latest-json: {e}. Nothing was written.")
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"Wrote {args.out}: version {args.version}, targets {', '.join(sorted(manifest['platforms']))}.")
    for name in left_out:
        print(f"Note: {name} (or its .sig) is not in {args.dir}; latest.json does not name it.")


if __name__ == "__main__":
    main()
