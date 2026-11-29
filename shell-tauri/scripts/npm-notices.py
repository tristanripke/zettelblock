"""Checks the npm part of THIRD_PARTY_NOTICES.md against web/package-lock.json.

The npm part ("## npm packages in the editor") is kept by hand, grouped by license text. This check makes sure that it names every package that ships,
at its locked version, and nothing else.

A package ships when web/package-lock.json has it without "dev": the editor bundle can
include it. NOT_BUNDLED names the few that are non-dev but never reach web/dist.

    python shell-tauri/scripts/npm-notices.py --check   (exit 1 on a difference)
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LOCK = os.path.join(ROOT, "web", "package-lock.json")
NOTICES = os.path.join(ROOT, "THIRD_PARTY_NOTICES.md")
START = "## npm packages in the editor"
END = "<!-- rust-crates: start"

# Non-dev packages that the editor bundle never includes, with the reason.
NOT_BUNDLED = {
    "commander": "katex's command line; the editor imports only the katex library",
}


def shipped():
    lock = json.load(open(LOCK, encoding="utf-8"))
    out = {}
    for key, info in lock["packages"].items():
        if not key.startswith("node_modules/") or info.get("dev") or info.get("devOptional"):
            continue
        name = key.rsplit("node_modules/", 1)[1]
        if name not in NOT_BUNDLED:
            out[name] = info["version"]
    return out


def listed():
    text = open(NOTICES, encoding="utf-8").read()
    start = text.index(START)
    end = text.find(END, start)
    part = text[start:end if end >= 0 else len(text)]
    out = {}
    for heading in re.findall(r"^### (.+)$", part, re.M):
        for item in heading.split(", "):
            m = re.match(r"(@?[^\s@][^\s]*) (\S+)$", item.strip())
            if m:
                out[m.group(1)] = m.group(2)
    return out


def main():
    want, have = shipped(), listed()
    problems = []
    for name, version in sorted(want.items()):
        if name not in have:
            problems.append(f"missing: {name} {version}")
        elif have[name] != version:
            problems.append(f"version: {name} is {version} in the lock, {have[name]} in the notices")
    for name in sorted(set(have) - set(want)):
        problems.append(f"extra: {name} {have[name]} is not a shipped package")
    lock_names = {k.rsplit("node_modules/", 1)[1] for k in json.load(open(LOCK, encoding="utf-8"))["packages"] if k}
    for name in NOT_BUNDLED:
        if name not in lock_names:
            problems.append(f"stale: NOT_BUNDLED names {name}, which the lock no longer has")
    if problems:
        print("npm-notices: THIRD_PARTY_NOTICES.md does not match web/package-lock.json:")
        for p in problems:
            print("  " + p)
        sys.exit(1)
    print(f"npm-notices: {len(want)} shipped packages, all in the notices")


if __name__ == "__main__":
    main()
