"""Writes the Rust part of THIRD_PARTY_NOTICES.md.

cargo about (config: shell-tauri/about.toml) lists the crates of the four desktop targets
and their license texts. This script:
- leaves out our own crates (zblock, zettelblock-app, zettelblock-core),
- stops when a crate for another system (Android) is in the list,
- names one license where a crate offers a choice: MIT where offered,
  through the order of `accepted` in about.toml,
- fills the texts that cargo about cannot find alone. It reads only file names such as
  LICENSE-MIT, so it misses license-mit (the windows crates) and LICENSE_MIT (the Tauri
  plugins). The script then takes the crate's own file that holds the chosen license.
  A crate with no such file gets the standard text, with the copyright lines of its other
  license files or the authors of its Cargo.toml,
- and groups crates with the same text, and writes the part between the markers.

    python shell-tauri/scripts/rust-notices.py          (writes THIRD_PARTY_NOTICES.md)
    python shell-tauri/scripts/rust-notices.py --check  (exit 1 when the file is out of date)

It needs cargo-about 0.9 (cargo install cargo-about --locked --features cli) and runs
offline, from the crates that cargo already downloaded.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import textwrap

HERE = os.path.dirname(os.path.abspath(__file__))
SHELL = os.path.dirname(HERE)
ROOT = os.path.dirname(SHELL)
NOTICES = os.path.join(ROOT, "THIRD_PARTY_NOTICES.md")
START = "<!-- rust-crates: start. Made by shell-tauri/scripts/rust-notices.py; do not edit by hand. -->"
END = "<!-- rust-crates: end -->"
TARGETS = ["x86_64-pc-windows-msvc", "aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-unknown-linux-gnu"]
# Crates for systems that Zettelblock does not ship. Android-only crates stay out.
OTHER_SYSTEMS = re.compile(r"^(jni|jni-sys|jni-macros|ndk|ndk-sys|ndk-context|android.*|.*-android|.*-ios)$")
# Text that a license file of each kind holds, to pick the crate's own file.
MARKS = {
    "MIT": ["permission is hereby granted, free of charge"],
    "Apache-2.0": ["apache license", "version 2.0"],
    "ISC": ["permission to use, copy, modify, and/or distribute"],
    "BSD-3-Clause": ["redistribution and use in source and binary forms", "endorse or promote"],
    "BSD-2-Clause": ["redistribution and use in source and binary forms"],
    "BSL-1.0": ["boost software license"],
    "Zlib": ["altered source versions must be plainly marked"],
    "MPL-2.0": ["mozilla public license"],
    "Unicode-3.0": ["unicode"],
}
LICENSE_NAME = re.compile(r"^(licen[cs]e|copying|copyright|notice)", re.I)


def fail(text):
    sys.exit("rust-notices: " + text)


def about():
    # Through a file: cargo about refuses a pipe when it runs under PowerShell.
    fd, out = tempfile.mkstemp(prefix="rust-notices-", suffix=".json")
    os.close(fd)
    try:
        cmd = ["cargo", "about", "generate", "--format", "json", "-c", "about.toml", "--offline", "--fail", "-o", out]
        r = subprocess.run(cmd, cwd=SHELL, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode != 0:
            fail("cargo about failed:\n" + r.stderr[-3000:])
        with open(out, encoding="utf-8") as f:
            return json.load(f)
    finally:
        os.remove(out)


def accepted_order():
    text = open(os.path.join(SHELL, "about.toml"), encoding="utf-8").read()
    block = re.search(r"accepted\s*=\s*\[(.*?)\]", text, re.S)
    return re.findall(r'"([^"]+)"', block.group(1)) if block else []


def clean(text):
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = [line.rstrip() for line in textwrap.dedent(text).split("\n")]
    return "\n".join(lines).strip("\n")


def norm(text):
    return re.sub(r"\s+", " ", text).strip().lower()


def license_files(folder):
    out = []
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if os.path.isfile(path) and LICENSE_NAME.match(name):
            try:
                out.append((name, open(path, encoding="utf-8").read()))
            except (UnicodeDecodeError, OSError):
                pass
    return out


def own_text(package, license_id):
    """The crate's own file for this license, or None."""
    marks = MARKS.get(license_id)
    if not marks:
        return None
    folder = os.path.dirname(package["manifest_path"])
    found = [(n, t) for n, t in license_files(folder) if all(m in norm(t) for m in marks)]
    if license_id == "MIT":
        found = [(n, t) for n, t in found if "apache license" not in norm(t)]
    if license_id == "BSD-2-Clause":
        found = [(n, t) for n, t in found if "endorse or promote" not in norm(t)]
    if not found:
        return None
    # Prefer a file named after the license (LICENSE-MIT over LICENSE when both match).
    token = license_id.split("-")[0].lower()
    found.sort(key=lambda f: (token not in f[0].lower(), f[0]))
    return clean(found[0][1])


def copyright_of(package):
    """The copyright lines of the crate's license files, else its authors."""
    folder = os.path.dirname(package["manifest_path"])
    lines = []
    for _, text in license_files(folder):
        for line in text.splitlines():
            s = line.strip()
            if re.match(r"(?i)^copyright\b(?!\s+notice)", s) and "[yyyy]" not in s.lower() and "<year>" not in s.lower() and s not in lines:
                lines.append(s)
    if lines:
        return lines
    authors = [re.sub(r"\s*<[^>]*>", "", a).strip() for a in package.get("authors") or []]
    authors = [a for a in authors if a]
    if authors:
        return ["Copyright: " + ", ".join(authors)]
    where = package.get("repository") or f"https://crates.io/crates/{package['name']}"
    return [f"Copyright: the authors of {package['name']} ({where})"]


def build():
    data = about()
    order = accepted_order()
    groups = {}  # (license id, normalized text) -> {"id", "text", "crates", "standard"}
    seen = set()
    for lic in data["licenses"]:
        for use in lic["used_by"]:
            package = use["crate"]
            if package["source"] is None:
                continue  # our own crates
            name, version = package["name"], package["version"]
            if OTHER_SYSTEMS.match(name):
                fail(f"{name} {version} is for another system; check the targets in about.toml.")
            text, standard = clean(lic["text"]), False
            if not lic.get("source_path"):
                own = own_text(package, lic["id"])
                if own:
                    text = own
                else:
                    text, standard = "\n".join(copyright_of(package)) + "\n\n" + text, True
            key = (lic["id"], norm(text))
            g = groups.setdefault(key, {"id": lic["id"], "text": text, "crates": set(), "standard": standard, "packages": {}})
            g["crates"].add((name, version))
            g["packages"][(name, version)] = package
            seen.add((name, version))
    shipped = {(c["package"]["name"], c["package"]["version"]) for c in data["crates"] if c["package"]["source"] is not None}
    missing = shipped - seen
    if missing:
        fail("no license text for " + ", ".join(f"{n} {v}" for n, v in sorted(missing)))
    for g in groups.values():
        if order and g["id"] not in order:
            fail(f"license {g['id']} is not in accepted of about.toml")
    rank = {lic: i for i, lic in enumerate(order)}
    ordered = sorted(groups.values(), key=lambda g: (rank.get(g["id"], 99), sorted(g["crates"])[0]))
    return render(ordered, len(shipped))


def render(groups, count):
    out = [
        START,
        "## Rust crates in the app",
        "",
        "The desktop app (Windows, macOS and Linux) is built from the Rust crates below. They come from",
        "shell-tauri/Cargo.lock, for the targets " + ", ".join(TARGETS) + ".",
        "Not every crate is in every build. A crate that offers a choice of licenses is listed under the",
        "license that Zettelblock uses: MIT where it is offered. A crate under more than one license at",
        "once (for example ring: Apache-2.0 AND ISC) is listed under each of them.",
        "",
        f"{count} crates, {len(groups)} license texts.",
        "",
    ]
    for g in groups:
        crates = sorted(g["crates"])
        out.append("### " + ", ".join(f"{n} {v}" for n, v in crates))
        out.append("")
        out.append("License: " + g["id"])
        out.append("")
        if g["id"] == "MPL-2.0":
            for key in crates:
                p = g["packages"][key]
                link = f"https://crates.io/crates/{key[0]}/{key[1]}"
                repo = p.get("repository")
                out.append(f"Source code of {key[0]} {key[1]}: {link}" + (f" ({repo})" if repo else ""))
            out.append("")
        if g["standard"]:
            out.append(f"The crate has no {g['id']} license file. The text is the standard {g['id']} text, with the copyright of the crate.")
            out.append("")
        fence = "````" if "```" in g["text"] else "```"
        out += [fence, g["text"], fence, ""]
    out.append(END)
    return "\n".join(out) + "\n"


def main():
    section = build()
    raw = open(NOTICES, encoding="utf-8", newline="").read()
    # Keep the line endings of the checkout (git may write CRLF on Windows).
    crlf = "\r\n" in raw
    text = raw.replace("\r\n", "\n")
    if START in text and END in text:
        before = text[: text.index(START)]
        after = text[text.index(END) + len(END):].lstrip("\n")
        new = before + section + after
    else:
        new = text.rstrip("\n") + "\n\n" + section
    if "--check" in sys.argv:
        if new != text:
            fail("THIRD_PARTY_NOTICES.md is out of date: run python shell-tauri/scripts/rust-notices.py")
        print("rust-notices: up to date")
        return
    if new != text:
        with open(NOTICES, "w", encoding="utf-8", newline="") as f:
            f.write(new.replace("\n", "\r\n") if crlf else new)
        print("rust-notices: wrote THIRD_PARTY_NOTICES.md")
    else:
        print("rust-notices: no change")


if __name__ == "__main__":
    main()
