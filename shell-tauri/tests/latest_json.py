"""Check of shell-tauri/scripts/make-latest-json.py with a throwaway key (never the real one).

    python shell-tauri/tests/latest_json.py
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ROOT = zbtest.SHELL
SCRIPT = os.path.join(ROOT, "scripts", "make-latest-json.py")
NPX = "npx.cmd" if os.name == "nt" else "npx"


work = zbtest.work_folder("latest")


def key(name):
    path = os.path.join(work, name)
    subprocess.run([NPX, "tauri", "signer", "generate", "--ci", "-p", "", "-w", path], cwd=ROOT, check=True, capture_output=True)
    return path, open(path + ".pub", encoding="utf-8").read().strip()


test_key, test_pub = key("test.key")
other_key, _ = key("other.key")


def release(folder, version, signer=test_key, app_version=True, files=("Zettelblock-Setup-x64.exe", "zettelblock_amd64.deb", "zettelblock-x86_64.rpm", "Zettelblock-x86_64.AppImage")):
    os.makedirs(folder, exist_ok=True)
    for name in files:
        path = os.path.join(folder, name)
        open(path, "wb").write(os.urandom(1000))
        cmd = [NPX, "tauri", "signer", "sign", "-f", signer, "-p", ""] + (["--app-version", version] if app_version else []) + [path]
        subprocess.run(cmd, cwd=ROOT, check=True, capture_output=True)


notes = os.path.join(work, "notes")
os.makedirs(notes)
for lang, text in (("en", "**New:** English."), ("de", "**Neu:** Deutsch.")):
    open(os.path.join(notes, f"9.9.9.{lang}.md"), "w", encoding="utf-8").write(f"---\nversion: 9.9.9\ndate: 2026-12-01\nprivacy_changed: false\n---\n\n{text}\n")


def run(folder, version="9.9.9", pub=test_pub):
    out = os.path.join(folder, "latest.json")
    if os.path.exists(out):
        os.remove(out)
    r = subprocess.run([sys.executable, "-P", SCRIPT, "--version", version, "--dir", folder, "--out", out, "--pubkey", pub, "--notes-dir", notes], capture_output=True, text=True)
    return r, (json.load(open(out, encoding="utf-8")) if os.path.exists(out) else None)


good = os.path.join(work, "good")
release(good, "9.9.9")
r, m = run(good)
check("a good release gives latest.json", r.returncode == 0 and m is not None, r.stderr)
check("version, both notes, the date", m["version"] == "9.9.9" and m["notes"] == "**New:** English." and m["notes_de"] == "**Neu:** Deutsch." and m["pub_date"] == "2026-12-01T00:00:00Z", str(m)[:200])
check("Windows, .deb and .rpm targets, macOS left out with a note", sorted(m["platforms"]) == ["linux-x86_64-deb", "linux-x86_64-rpm", "windows-x86_64"] and "Zettelblock-universal.app.tar.gz" in r.stdout, r.stdout)
check("a signed AppImage in the folder is not named (the release has no AppImage)", "linux-x86_64" not in m["platforms"] and "AppImage" not in json.dumps(m), json.dumps(m["platforms"])[:200])
check("addresses on update.zettelblock.app/files/<version>/", m["platforms"]["windows-x86_64"]["url"] == "https://update.zettelblock.app/files/9.9.9/Zettelblock-Setup-x64.exe")
check("the signature is the .sig content", m["platforms"]["linux-x86_64-deb"]["signature"] == open(os.path.join(good, "zettelblock_amd64.deb.sig"), encoding="utf-8").read().strip())
check("the .rpm address", m["platforms"]["linux-x86_64-rpm"]["url"] == "https://update.zettelblock.app/files/9.9.9/zettelblock-x86_64.rpm")

wrong = os.path.join(work, "wrong-version")
release(wrong, "9.9.8")
r, m = run(wrong)
check("a signature for another version is refused", r.returncode != 0 and m is None and "signed for version 9.9.8" in r.stderr, r.stderr.strip())

plain = os.path.join(work, "no-version")
release(plain, "9.9.9", app_version=False)
r, m = run(plain)
check("a signature without a version is refused", r.returncode != 0 and m is None and "--app-version" in r.stderr, r.stderr.strip())

other = os.path.join(work, "other-key")
release(other, "9.9.9", signer=other_key)
r, m = run(other)
check("a signature of another key is refused", r.returncode != 0 and m is None and "another key" in r.stderr, r.stderr.strip())

r, m = run(good, version="9.9.7")
check("missing release notes are refused", r.returncode != 0 and m is None, r.stderr.strip())

empty = os.path.join(work, "empty")
os.makedirs(empty)
r, m = run(empty)
check("no signed file is refused", r.returncode != 0 and "no signed update file" in r.stderr, r.stderr.strip())

real = json.load(open(os.path.join(ROOT, "app", "tauri.conf.json"), encoding="utf-8"))["plugins"]["updater"]["pubkey"]
r, m = run(good, pub=real)
check("against the real public key, a test signature is refused", r.returncode != 0 and "another key" in r.stderr, r.stderr.strip())

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
