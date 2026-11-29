"""A start from inside a packaged app runs the app outside the package (ARCHITECTURE.md 18.3). Windows only. Run it from
inside an MSIX package, for example a terminal that a packaged app starts. Elsewhere it
skips. It uses test instances only and sends no key input. To find out whether it runs in a
package, it writes one empty zbtest- probe file into the root of the roaming AppData folder and
removes it again (in_package). Outside a package, that is all it changes.

1. zblock with ZETTELBLOCK_INSTANCE=pkgtest starts the app: the desktop shell
   (explorer.exe) is its parent, and its settings go to the real AppData, not
   to the package copy.
2. The app started directly with --instance=pkgrelaunch (as an agent could do)
   starts itself again through the shell and opens its file there.

Usage: python package_start.py --dir <folder with zettelblock.exe and zblock.exe>
"""
import argparse
import ctypes
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ROAMING = os.environ["APPDATA"]
USER = os.environ["USERPROFILE"]
# The real folder, past the redirection of the package (a UNC path is not redirected).
REAL_ROAMING = "\\\\localhost\\" + ROAMING[0] + "$" + ROAMING[2:]


def in_package():
    """As zettelblock_core::package::in_package: a package identity, or AppData writes
    that land in a package (a packaged app can start its terminals that way).

    The write is one empty probe file in the root of the roaming AppData folder, never inside a
    Zettelblock folder. Its name starts with zbtest- and is new for each call, it is created only if
    no file of that name exists (so it never overwrites one), and it is removed again at once."""
    length = ctypes.c_uint32(0)
    if ctypes.windll.kernel32.GetCurrentPackageFullName(ctypes.byref(length), None) != 15700:
        return True
    name = f"zbtest-package-probe-{os.getpid()}-{time.time_ns()}.tmp"
    marker = os.path.join(ROAMING, name)
    with open(marker, "x", encoding="utf-8"):
        pass
    try:
        base = os.path.join(os.environ["LOCALAPPDATA"], "Packages")
        return any(os.path.exists(os.path.join(base, p, "LocalCache", "Roaming", name)) for p in os.listdir(base))
    finally:
        os.remove(marker)


def package_copy(instance):
    """The redirected copy of the instance folder inside any package of this user."""
    found = []
    base = os.path.join(os.environ["LOCALAPPDATA"], "Packages")
    for p in os.listdir(base):
        folder = os.path.join(base, p, "LocalCache", "Roaming", "Zettelblock-" + instance)
        if os.path.isdir(folder):
            found.append(folder)
    return found


def process_info(pid):
    script = (f"$p = Get-CimInstance Win32_Process -Filter 'ProcessId={pid}'; "
              "$q = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $p.ParentProcessId); "
              "@{ cmd = $p.CommandLine; parent = $q.Name } | ConvertTo-Json -Compress")
    info = zbtest.powershell_json(script)
    return info if isinstance(info, dict) else {}


def wait_client(instance, seconds=60):
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            c = zbtest.Client(instance, 5)
            c.call("ping")
            return c
        except Exception:
            time.sleep(0.3)
    return None


def stop(c):
    pid = c.call("ping")["pid"]
    c.close()
    subprocess.run(["taskkill", "/PID", str(pid)], capture_output=True)


def wait_file(path, seconds=10):
    deadline = time.time() + seconds
    while time.time() < deadline:
        if os.path.isfile(path):
            return True
        time.sleep(0.2)
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    folder = os.path.abspath(ap.parse_args().dir)
    if os.name != "nt" or not in_package():
        print("SKIP: this process has no package identity. Run it from a terminal that a packaged (MSIX) app starts.")
        return 0
    app = os.path.join(folder, "zettelblock.exe")
    zblock = os.path.join(folder, "zblock.exe")

    # 1. zblock starts the app through the shell.
    env = dict(os.environ, ZETTELBLOCK_INSTANCE="pkgtest", ZETTELBLOCK_APP_DIR=folder)
    r = subprocess.run([zblock, "set", "flashSeconds", "3"], env=env, capture_output=True, text=True, timeout=60)
    check("zblock started the app and changed a setting", r.returncode == 0, (r.stdout + r.stderr).strip()[-200:])
    c = wait_client("pkgtest")
    if c:
        info = process_info(c.call("ping")["pid"])
        check("the desktop shell started the app", (info.get("parent") or "").lower() == "explorer.exe", json.dumps(info))
        check("the app got its instance as an argument", "--instance=pkgtest" in (info.get("cmd") or ""), info.get("cmd") or "")
        real = os.path.join(REAL_ROAMING, "Zettelblock-pkgtest", "settings.json")
        check("the settings are in the real AppData", wait_file(real), real)
        check("no copy of them is in a package", not package_copy("pkgtest"), ", ".join(package_copy("pkgtest")))
        stop(c)

    # 2. The app started directly inside the package starts itself again outside.
    work = zbtest.work_folder("pkg")
    note = os.path.join(work, "note.md")
    with open(note, "w", encoding="utf-8") as f:
        f.write("# Package start\n")
    env = {k: v for k, v in os.environ.items() if k != "ZETTELBLOCK_INSTANCE"}
    first = subprocess.Popen([app, "--instance=pkgrelaunch", note], env=env, **zbtest.launch_options())
    try:
        code = first.wait(30)
    except subprocess.TimeoutExpired:
        code = None
    check("the first start ends at once", code == 0, f"exit {code}")
    c = wait_client("pkgrelaunch")
    check("the second start answers", c is not None)
    if c:
        pid = c.call("ping")["pid"]
        info = process_info(pid)
        check("the second start runs from the desktop shell", pid != first.pid and (info.get("parent") or "").lower() == "explorer.exe", json.dumps(info))
        check("it is marked as relaunched", "--relaunched" in (info.get("cmd") or ""), info.get("cmd") or "")
        deadline = time.time() + 30
        paths = []
        while time.time() < deadline:
            paths = [t.get("path") for t in c.call("listTabs")["tabs"]]
            if any(p and os.path.normcase(p) == os.path.normcase(note) for p in paths):
                break
            time.sleep(0.3)
        check("it opened the file of the first start", any(p and os.path.normcase(p) == os.path.normcase(note) for p in paths), json.dumps(paths))
        c.call("updateSettings", {"flashSeconds": 3})
        real = os.path.join(REAL_ROAMING, "Zettelblock-pkgrelaunch", "settings.json")
        check("its settings are in the real AppData", wait_file(real), real)
        check("no copy of them is in a package", not package_copy("pkgrelaunch"), ", ".join(package_copy("pkgrelaunch")))
        stop(c)

    print("FAILS:", fails)
    return zbtest.exit_code()


if __name__ == "__main__":
    sys.exit(main())
