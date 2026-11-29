"""Sets the version of Zettelblock in every file that holds it, or checks that they agree.

The version lives in these files, and they must agree:
- shell-tauri/app/tauri.conf.json: "version" (the installers, the updater, the About page),
- shell-tauri/Cargo.toml: [workspace.package] version, and the three own crates in Cargo.lock,
- shell-tauri/package.json and web/package.json, and the root entries of their package-lock.json.

The release notes publishing/release-notes/<version>.en.md and .de.md must exist for a
version. --date also sets their "date:" front matter (it is "TBD" until the release day).
check-release-notes.sh checks the rest of the notes.

    python shell-tauri/scripts/set-version.py --check                 (exit 1 when the files differ)
    python shell-tauri/scripts/set-version.py --print                 (only the version, exit 1 when the files differ)
    python shell-tauri/scripts/set-version.py 1.0.0                   (sets the version)
    python shell-tauri/scripts/set-version.py 1.0.0 --date 2000-01-01 (and the date of the notes)

Only the release commit changes the version. Run it there and commit
every changed file. The edited Cargo.lock passes cargo's --locked check as it is.
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SEMVER = re.compile(r"^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$")
OWN_CRATES = ("zettelblock-app", "zettelblock-core", "zblock")


def path(rel):
    return os.path.join(ROOT, *rel.split("/"))


def read(rel):
    with open(path(rel), encoding="utf-8", newline="") as f:
        return f.read()


def write(rel, text):
    with open(path(rel), "w", encoding="utf-8", newline="") as f:
        f.write(text)


# Each place: (file, pattern with one group for the version). Text edits keep the format.
def places():
    out = [
        ("shell-tauri/app/tauri.conf.json", re.compile(r'^  "version": "([^"]+)"', re.M)),
        ("shell-tauri/Cargo.toml", re.compile(r'^\[workspace\.package\]\nversion = "([^"]+)"', re.M)),
    ]
    for name in OWN_CRATES:
        out.append(("shell-tauri/Cargo.lock", re.compile(r'^name = "' + re.escape(name) + r'"\nversion = "([^"]+)"', re.M)))
    for pkg in ("shell-tauri", "web"):
        out.append((pkg + "/package.json", re.compile(r'^  "version": "([^"]+)"', re.M)))
        # The lock: the top "version", and the one of the root package ("packages" > "").
        out.append((pkg + "/package-lock.json", re.compile(r'^  "version": "([^"]+)"', re.M)))
        out.append((pkg + "/package-lock.json", re.compile(r'^    "": \{\n(?:      .*\n)*?      "version": "([^"]+)"', re.M)))
    return out


def current():
    found = []
    for rel, rx in places():
        text = read(rel).replace("\r\n", "\n")
        m = rx.search(text)
        found.append((rel, rx, m.group(1) if m else None))
    return found


def notes_problems(version):
    out = []
    for lang in ("en", "de"):
        rel = f"publishing/release-notes/{version}.{lang}.md"
        if not os.path.exists(path(rel)):
            out.append(f"missing: {rel}")
            continue
        head = read(rel).replace("\r\n", "\n")
        if not re.search(r"^version: " + re.escape(version) + r"$", head, re.M):
            out.append(f"{rel}: the front matter does not say version: {version}")
    return out


def agreed_version():
    """The version that every file holds, and the problems when they do not agree."""
    found = current()
    versions = {v for _, _, v in found}
    problems = [f"not found: the version in {rel}" for rel, _, v in found if v is None]
    if len(versions - {None}) > 1:
        for rel, _, v in found:
            problems.append(f"{rel}: {v}")
    return next(iter(versions - {None}), None), problems


def print_version():
    """Prints only the version, for a workflow. Exit 1 when the files differ or it is not a version."""
    version, problems = agreed_version()
    if not problems and version and not SEMVER.match(version):
        problems.append(f"'{version}' is not a version such as 1.0.0")
    if problems:
        print("set-version: no version to print:", file=sys.stderr)
        for p in problems:
            print("  " + p, file=sys.stderr)
        sys.exit(1)
    print(version)


def check():
    version, problems = agreed_version()
    if problems:
        print("set-version: the files do not agree:")
        for p in problems:
            print("  " + p)
        sys.exit(1)
    print(f"set-version: every file has {version}")
    for p in notes_problems(version):
        print("  note: " + p)


def set_version(version, date):
    if not SEMVER.match(version):
        sys.exit(f"set-version: '{version}' is not a version such as 1.0.0")
    if date and not re.match(r"^\d{4}-\d{2}-\d{2}$", date):
        sys.exit(f"set-version: '{date}' is not a date such as 2000-01-01")
    changed = set()
    for rel, rx, old in current():
        if old is None:
            sys.exit(f"set-version: the version in {rel} was not found. Nothing more was changed.")
        raw = read(rel)
        nl = "\r\n" if "\r\n" in raw else "\n"
        text = raw.replace("\r\n", "\n")
        m = rx.search(text)
        new = text[: m.start(1)] + version + text[m.end(1):]
        if new != text:
            write(rel, new.replace("\n", nl))
            changed.add(rel)
    for rel in ("shell-tauri/package.json", "web/package.json", "shell-tauri/package-lock.json", "web/package-lock.json", "shell-tauri/app/tauri.conf.json"):
        json.loads(read(rel))  # still valid JSON
    if date:
        for lang in ("en", "de"):
            rel = f"publishing/release-notes/{version}.{lang}.md"
            if os.path.exists(path(rel)):
                raw = read(rel)
                new = re.sub(r"^date: .*$", "date: " + date, raw, count=1, flags=re.M)
                if new != raw:
                    write(rel, new)
                    changed.add(rel)
    for rel in sorted(changed):
        print("changed: " + rel)
    check()


def main():
    args = sys.argv[1:]
    if args == ["--check"]:
        check()
    elif args == ["--print"]:
        print_version()
    elif len(args) == 1 and not args[0].startswith("-"):
        set_version(args[0], None)
    elif len(args) == 3 and args[1] == "--date":
        set_version(args[0], args[2])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
