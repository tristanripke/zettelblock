"""End-to-end update test on Windows: install a test copy 0.1.0, let it update itself to
0.2.0 from a local server, then uninstall it (ARCHITECTURE.md 18.8).

The test copy has its own name and folder, so it never touches the normal Zettelblock install.

The test copy is apart from the normal install in every way:
- Product name "Zettelblock Update Test", program ZettelblockUpdTest.exe, identifier
  app.zettelblock.updtest: its own install folder, uninstall entry and WebView2 data.
- The instance is built in (ZETTELBLOCK_BUILD_INSTANCE), so its settings, pipe and data
  are its own even when the installer starts it with no environment.
- /S /NS /NOOPTIONS: no shortcut, no "Open with", no right-click entry, no PATH, no agents.
- A throwaway key pair and a localhost address. The real key is never touched.
At the end it uninstalls the test copy, removes its folders, and compares the normal
install with the state before the test. A release build has no debug hook, so the test
drives the copy only through its settings file and the control channel.

    cd web && npm run build
    python shell-tauri/tests/update_e2e.py
"""
import glob
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import winreg

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ROOT = zbtest.SHELL
NPX = "npx.cmd"
PRODUCT = "Zettelblock Update Test"
BINARY = "ZettelblockUpdTest"
IDENTIFIER = "app.zettelblock.updtest"
INSTANCE = "updteste2e"
PORT = 47622
BASE = f"http://127.0.0.1:{PORT}"
TARGET = os.path.join(tempfile.gettempdir(), "zb-e2e-target")
LOCAL, ROAMING = os.environ["LOCALAPPDATA"], os.environ["APPDATA"]
INSTDIR = os.path.join(LOCAL, "Programs", PRODUCT)
CONFIG_DIR = os.path.join(ROAMING, "Zettelblock-" + INSTANCE)
UNINSTKEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall" + "\\" + PRODUCT
PRODUCT_KEY = r"Software\zettelblock" + "\\" + PRODUCT


def reg_value(key, name, root=winreg.HKEY_CURRENT_USER):
    try:
        with winreg.OpenKey(root, key) as k:
            return winreg.QueryValueEx(k, name)[0]
    except OSError:
        return None


def reg_exists(key):
    try:
        winreg.OpenKey(winreg.HKEY_CURRENT_USER, key).Close()
        return True
    except OSError:
        return False


def classes_with_zettelblock():
    out = []
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Classes") as k:
        i = 0
        while True:
            try:
                name = winreg.EnumKey(k, i)
            except OSError:
                break
            if "zettelblock" in name.lower():
                out.append(name)
            i += 1
    return sorted(out)


def stat(path):
    try:
        s = os.stat(path)
        return (s.st_size, int(s.st_mtime))
    except OSError:
        return None


def installed_state():
    """What the test must not change: the normal install, data, shortcuts and registrations."""
    key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Zettelblock"
    location = (reg_value(key, "InstallLocation") or "").strip('"')
    home = os.path.expanduser("~")
    skills = [os.path.join(home, ".claude", "skills", "zettelblock", "SKILL.md"), os.path.join(home, ".codex", "skills", "zettelblock", "SKILL.md"),
              os.path.join(home, ".config", "opencode", "skills", "zettelblock", "SKILL.md")]
    menus = os.path.join(ROAMING, "Microsoft", "Windows", "Start Menu", "Programs")
    return {
        "version": reg_value(key, "DisplayVersion"),
        "folder": location,
        "program": stat(os.path.join(location, "Zettelblock.exe")) if location else None,
        "settings": stat(os.path.join(ROAMING, "Zettelblock", "settings.json")),
        "PATH": reg_value("Environment", "Path"),
        "classes": classes_with_zettelblock(),
        "desktop": sorted(os.path.basename(p) for p in glob.glob(os.path.join(os.path.expanduser("~"), "Desktop", "*.lnk"))),
        "start menu": sorted(os.path.relpath(p, menus) for p in glob.glob(os.path.join(menus, "**", "*.lnk"), recursive=True)),
        "skills": [stat(p) for p in skills],
    }


def test_processes():
    r = subprocess.run(["tasklist", "/FI", f"IMAGENAME eq {BINARY}.exe", "/FO", "CSV", "/NH"], capture_output=True, text=True)
    return [line.split('","')[1] for line in r.stdout.splitlines() if line.startswith(f'"{BINARY}.exe"')]


def kill_test_processes():
    for pid in test_processes():
        subprocess.run(["taskkill", "/F", "/PID", pid], capture_output=True)


def connect(seconds):
    end = time.time() + seconds
    while time.time() < end:
        try:
            c = zbtest.Client(INSTANCE, 2)
            c.call("ping")
            return c
        except (RuntimeError, OSError):
            time.sleep(0.5)
    return None


def quit_app(c):
    """A normal quit (the app's own window gets WM_CLOSE, as from its close button), then wait until the
    process is gone."""
    pid = c.call("ping")["pid"]
    c.close()
    zbtest._close_request(pid)
    end = time.time() + 30
    while time.time() < end and str(pid) in test_processes():
        time.sleep(0.2)
    return str(pid) not in test_processes()


def wait_update_state(c, wanted, seconds):
    end = time.time() + seconds
    s = c.call("getSettings")
    while time.time() < end and s.get("update", {}).get("state") not in wanted:
        time.sleep(0.3)
        s = c.call("getSettings")
    return s


# ---- Leftovers of an earlier run stop the test: it never removes what it did not make ----
if os.path.exists(INSTDIR) or os.path.exists(CONFIG_DIR) or reg_exists(UNINSTKEY) or reg_exists(PRODUCT_KEY) or test_processes():
    sys.exit(f"A test copy is still there ({INSTDIR}, {CONFIG_DIR}, {UNINSTKEY} or {PRODUCT_KEY}). Remove it first.")
before = installed_state()
print("The normal install before:", json.dumps({k: before[k] for k in ("version", "folder", "program", "settings")}))

# ---- The throwaway key ----
work = zbtest.work_folder("update-e2e")
key = os.path.join(work, "test.key")
subprocess.run([NPX, "tauri", "signer", "generate", "--ci", "-p", "", "-w", key], cwd=ROOT, check=True, capture_output=True)
pubkey = open(key + ".pub", encoding="utf-8").read().strip()


def build(version):
    conf = {
        "productName": PRODUCT,
        "mainBinaryName": BINARY,
        "identifier": IDENTIFIER,
        "version": version,
        "plugins": {"updater": {"endpoints": [f"{BASE}/latest.json"], "pubkey": pubkey, "dangerousInsecureTransportProtocol": True}},
    }
    conf_file = os.path.join(work, f"conf-{version}.json")
    json.dump(conf, open(conf_file, "w", encoding="utf-8"))
    env = dict(os.environ, CARGO_TARGET_DIR=TARGET, ZETTELBLOCK_BUILD_INSTANCE=INSTANCE)
    env.pop("ZETTELBLOCK_INSTANCE", None)
    r = subprocess.run([NPX, "tauri", "build", "--config", "app/tauri.conf.json", "--config", conf_file, "--bundles", "nsis"],
                       cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    made = os.path.join(TARGET, "release", "bundle", "nsis", f"{PRODUCT}_{version}_x64-setup.exe")
    if r.returncode != 0 or not os.path.isfile(made):
        print(r.stdout[-1500:], r.stderr[-2500:])
        sys.exit(f"The test build {version} failed.")
    copy = os.path.join(work, f"setup-{version}.exe")
    shutil.copyfile(made, copy)
    return copy


setup_old = build("0.1.0")
setup_new = build("0.2.0")
subprocess.run([NPX, "tauri", "signer", "sign", "-f", key, "-p", "", "--app-version", "0.2.0", setup_new], cwd=ROOT, check=True, capture_output=True)
signature = open(setup_new + ".sig", encoding="utf-8").read().strip()
new_bytes = open(setup_new, "rb").read()
print(f"Built {os.path.basename(setup_old)} and {os.path.basename(setup_new)} ({len(new_bytes)} bytes, signed for 0.2.0).", flush=True)

# ---- The local update server ----
requests = []
manifest = {"version": "0.2.0", "notes": "Test notes.", "notes_de": "Testhinweise.", "pub_date": "2026-11-02T12:00:00Z",
            "platforms": {"windows-x86_64": {"signature": signature, "url": f"{BASE}/files/0.2.0/setup.exe"}}}
routes = {"/latest.json": json.dumps(manifest).encode(), "/files/0.2.0/setup.exe": new_bytes}


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        requests.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}})
        body = routes.get(self.path)
        self.send_response(200 if body is not None else 404)
        self.send_header("Content-Length", str(len(body or b"")))
        self.end_headers()
        self.wfile.write(body or b"")

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
app_env = {k: v for k, v in os.environ.items() if k not in ("ZETTELBLOCK_INSTANCE", "ZETTELBLOCK_TEST_INSTALL_KIND")}
program = os.path.join(INSTDIR, BINARY + ".exe")

try:
    # ---- Install 0.1.0 ----
    r = subprocess.run([setup_old, "/S", "/NS", "/NOOPTIONS"], timeout=300)
    check("the test copy 0.1.0 installs in its own folder", r.returncode == 0 and os.path.isfile(program) and os.path.isfile(os.path.join(INSTDIR, "uninstall.exe")), INSTDIR)
    check("its own uninstall entry, version 0.1.0", reg_value(UNINSTKEY, "DisplayVersion") == "0.1.0", str(reg_value(UNINSTKEY, "DisplayVersion")))
    check("the silent install started nothing", test_processes() == [], str(test_processes()))
    kill_test_processes()

    # The user's answer to the first-start question: Automatic.
    os.makedirs(CONFIG_DIR, exist_ok=True)
    json.dump({"updateMode": "automatic"}, open(os.path.join(CONFIG_DIR, "settings.json"), "w", encoding="utf-8"))

    # ---- Run 1: 0.1.0 finds 0.2.0, downloads and verifies it ----
    subprocess.Popen([program], env=app_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    c = connect(90)
    check("the installed test copy answers on its own instance", c is not None)
    s = c.call("getSettings")
    check("it runs 0.1.0 in Automatic mode", s.get("version") == "0.1.0" and s.get("updateMode") == "automatic", f"{s.get('version')} {s.get('updateMode')}")
    s = wait_update_state(c, ("ready", "error"), 90)
    check("Automatic: found, downloaded and verified 0.2.0", s["update"] == {"state": "ready", "available": "0.2.0"}, str(s.get("update")))
    check("one check and one download, nothing else", [r["path"] for r in requests] == ["/latest.json", "/files/0.2.0/setup.exe"], str([r["path"] for r in requests]))
    head = requests[0]["headers"]
    check("the check has no cookie and no ID", set(head) <= {"host", "user-agent", "accept", "accept-encoding", "connection"} and head.get("user-agent", "").startswith("tauri-plugin-updater/"), str(head))
    pending = os.path.join(CONFIG_DIR, "update", "pending.bin")
    check("the package waits beside the settings", os.path.isfile(pending) and open(pending, "rb").read() == new_bytes)
    check("nothing installs while it runs", reg_value(UNINSTKEY, "DisplayVersion") == "0.1.0")
    check("a normal quit", quit_app(c))

    # ---- Run 2: the next start installs 0.2.0 and starts it ----
    t0 = time.time()
    subprocess.Popen([program], env=app_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    c, version = None, None
    end = time.time() + 240
    while time.time() < end:
        c = connect(5)
        if c:
            try:
                version = c.call("getSettings").get("version")
            except RuntimeError:
                version = None
            if version == "0.2.0":
                break
            c.close()
            c = None
        time.sleep(1)
    check("at the next start the update installs, and 0.2.0 starts by itself", version == "0.2.0", f"{version} after {time.time() - t0:.0f} s")
    check("the uninstall entry says 0.2.0", reg_value(UNINSTKEY, "DisplayVersion") == "0.2.0", str(reg_value(UNINSTKEY, "DisplayVersion")))
    check("the install folder is the same", reg_value(UNINSTKEY, "InstallLocation") in (INSTDIR, f'"{INSTDIR}"'), str(reg_value(UNINSTKEY, "InstallLocation")))
    if c:
        check("the settings stayed: still Automatic", c.call("getSettings").get("updateMode") == "automatic")
        s = wait_update_state(c, ("upToDate", "error"), 60)
        check("0.2.0 checks and is up to date", s["update"]["state"] == "upToDate", str(s.get("update")))
        check("the stored package went", not os.path.exists(pending))
        check("a normal quit of 0.2.0", quit_app(c))
finally:
    server.shutdown()
    kill_test_processes()
    # ---- Uninstall the test copy and remove its folders ----
    uninstaller = os.path.join(INSTDIR, "uninstall.exe")
    if os.path.isfile(uninstaller):
        subprocess.run([uninstaller, "/S", f"_?={INSTDIR}"], timeout=180)
    kill_test_processes()
    for folder in (INSTDIR, CONFIG_DIR, os.path.join(LOCAL, IDENTIFIER), os.path.join(ROAMING, IDENTIFIER), os.path.join(ROAMING, PRODUCT)):
        shutil.rmtree(folder, ignore_errors=True)
    # A silent uninstall keeps the install location key (stock Tauri, without "delete app
    # data"). This is the test copy's own key. The parent key and its other keys stay.
    try:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, PRODUCT_KEY)
    except OSError:
        pass
    check("the test copy is gone: folder, data, uninstall entry, registry key",
          not os.path.exists(INSTDIR) and not os.path.exists(CONFIG_DIR) and not reg_exists(UNINSTKEY) and not reg_exists(PRODUCT_KEY) and not os.path.exists(os.path.join(LOCAL, IDENTIFIER)))
    check("no test program runs", test_processes() == [])

after = installed_state()
for name in before:
    check(f"the normal install is unchanged: {name}", before[name] == after[name], f"{before[name]} / {after[name]}" if before[name] != after[name] else "")
print("FAILS:", fails)
sys.exit(zbtest.exit_code())
