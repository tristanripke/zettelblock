"""Live check of the updater (ARCHITECTURE.md 18.8), Windows, debug build.

It never touches the real update key or the real update server:
- A throwaway key pair in a temporary folder signs a test package.
- A debug build of the app, in its own target folder, gets that test public key and a
  local address through TAURI_CONFIG (the normal build keeps the real key).
- A local HTTP server answers and records every request.
No installer runs: the test acts as an installed copy only up to "ready".

    python shell-tauri/tests/updates.py
"""
import atexit
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ROOT = zbtest.SHELL
PORT = 47621
BASE = f"http://127.0.0.1:{PORT}"
TARGET = os.path.join(tempfile.gettempdir(), "zb-updtest-target")
APP = os.path.join(TARGET, "debug", "zettelblock.exe")
NPX = "npx.cmd" if os.name == "nt" else "npx"


# ---- The throwaway key and the signed test package ----
work = zbtest.work_folder("updtest")
key = os.path.join(work, "test.key")
subprocess.run([NPX, "tauri", "signer", "generate", "--ci", "-p", "", "-w", key], cwd=ROOT, check=True, capture_output=True)
pubkey = open(key + ".pub", encoding="utf-8").read().strip()


def signed_package(version, name, body):
    path = os.path.join(work, name)
    with open(path, "wb") as f:
        f.write(body)
    subprocess.run([NPX, "tauri", "signer", "sign", "-f", key, "-p", "", "--app-version", version, path], cwd=ROOT, check=True, capture_output=True)
    return open(path + ".sig", encoding="utf-8").read().strip()


package = os.urandom(200_000)
good_sig = signed_package("0.2.0", "update-0.2.0.exe", package)
wrong_version_sig = signed_package("0.1.5", "update-0.1.5.exe", package)


def manifest(version="0.2.0", signature=None, url_name="update-0.2.0.exe"):
    return {
        "version": version,
        "notes": "**New:** the English notes.",
        "notes_de": "**Neu:** die deutschen Hinweise.",
        "pub_date": "2026-11-02T12:00:00Z",
        "platforms": {"windows-x86_64": {"signature": signature or good_sig, "url": f"{BASE}/files/{version}/{url_name}"}},
    }


# ---- The local update server ----
routes = {}
requests = []


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        requests.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}})
        status, body = routes.get(self.path, (404, b"not found"))
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()


def serve_manifest(m):
    routes["/k/latest.json"] = (200, json.dumps(m).encode())


routes[f"/files/0.2.0/update-0.2.0.exe"] = (200, package)
serve_manifest(manifest())


def checks_made():
    return [r for r in requests if r["path"] == "/k/latest.json"]


# ---- The test build ----
config = {"plugins": {"updater": {"endpoints": [f"{BASE}/k/latest.json"], "pubkey": pubkey, "dangerousInsecureTransportProtocol": True}}}
env = dict(os.environ, CARGO_TARGET_DIR=TARGET, TAURI_CONFIG=json.dumps(config))
build = subprocess.run(["cargo", "build", "-p", "zettelblock-app"], cwd=ROOT, env=env, capture_output=True, text=True)
if build.returncode != 0:
    print(build.stderr[-2000:])
    sys.exit("The test build failed.")

INSTANCE = zbtest.unique_instance("updtest")
CONFIG_DIR = zbtest.config_folder(INSTANCE)
# Each start keeps the folders of the instance, because the next start must find the update of the
# last one. They go when the script ends, also when it stops early.
atexit.register(zbtest.remove_instance_folders, INSTANCE)
docs = zbtest.work_folder("updtest-docs")
first_file = os.path.join(docs, "a.md")
open(first_file, "w").write("# a\n")


@contextmanager
def started(kind):
    """The app as an install of the kind, with the first file shown."""
    env = dict(os.environ, ZETTELBLOCK_TEST_INSTALL_KIND=kind)
    with zbtest.app(INSTANCE, first_file, program=APP, env=env, timeout=90, keep_settings=True) as (proc, c):
        for _ in range(600):
            if zbtest.tab_of(c, first_file):
                break
            time.sleep(0.1)
        yield c


def state(c):
    return c.call("debug", {"action": "updates"})


def wait_state(c, wanted, seconds=20):
    end = time.time() + seconds
    s = state(c)
    while time.time() < end and s["state"]["state"] not in wanted:
        time.sleep(0.1)
        s = state(c)
    return s


def page_call(c, method, params):
    zbtest.page_eval(c, "window.__zbU = undefined; window.zettelblock.shellCall(%s, %s)"
                     ".then(r => window.__zbU = JSON.stringify(r), e => window.__zbU = 'ERR ' + String(e && e.message || e)); 0"
                     % (json.dumps(method), json.dumps(params)))
    for _ in range(200):
        r = zbtest.page_eval(c, "window.__zbU === undefined ? null : window.__zbU")
        if r is not None:
            return r
        time.sleep(0.05)
    return None


# ---- Run 1: a new install, no answer yet ----
with started("installer") as c:
    time.sleep(8)
    check("no answer yet: no contact with the update server", checks_made() == [], str(len(checks_made())))
    s = state(c)
    check("updateState: idle, mode null, can install", s["state"]["state"] == "idle" and s["state"]["mode"] is None and s["state"]["canInstall"] is True, str(s["state"]))
    settings = c.call("getSettings")
    check("agents read the update state and the version", settings.get("update", {}).get("state") == "idle" and settings.get("version"), str(settings.get("update")))
    try:
        c.call("updateCommand", {"action": "check"})
        check("agents have no updateCommand", False)
    except RuntimeError as e:
        check("agents have no updateCommand", "Unknown method" in str(e), str(e))
    try:
        c.call("updateSettings", {"updateMode": "automatic"})
        check("agents cannot set the update mode", False)
    except RuntimeError as e:
        check("agents cannot set the update mode", "Updates" in str(e), str(e))
    check("still no contact", checks_made() == [])

    # The user's check, before any answer: allowed.
    r = page_call(c, "updateCommand", {"action": "check"})
    s = wait_state(c, ("available", "error"))
    check("the user's check finds 0.2.0", r == '{"ok":true}' and s["state"]["state"] == "available" and s["state"]["version"] == "0.2.0", f"{r} {s['state']}")
    check("the notes come in both languages", s["state"]["notes"] == "**New:** the English notes." and s["state"]["notesDe"] == "**Neu:** die deutschen Hinweise.")
    check("lastCheck is an ISO time", (s["state"]["lastCheck"] or "").startswith("20"), str(s["state"]["lastCheck"]))
    req = checks_made()[-1]["headers"]
    check("one request, with the updater User-Agent", len(checks_made()) == 1 and req.get("user-agent", "").startswith("tauri-plugin-updater/"), str(req))
    check("no cookie, no ID, no extra header", "cookie" not in req and set(req) <= {"host", "user-agent", "accept", "accept-encoding", "connection"}, str(sorted(req)))
    check("the address holds no version and no system", checks_made()[-1]["path"] == "/k/latest.json")
    check("Manual: no download by itself", state(c)["pending"] is None and not any(r["path"].startswith("/files/") for r in requests))

    # Download: the signature is checked, the package waits beside the settings.
    r = page_call(c, "updateCommand", {"action": "download"})
    s = wait_state(c, ("ready", "error"))
    check("download makes it ready", r == '{"ok":true}' and s["state"]["state"] == "ready" and s["pending"] == "0.2.0", f"{r} {s['state']['state']} {s['pending']}")
    check("the package is kept in the update folder", os.path.isfile(os.path.join(CONFIG_DIR, "update", "pending.bin")) and open(os.path.join(CONFIG_DIR, "update", "pending.bin"), "rb").read() == package)

    # The first-start answer takes effect: Notify checks at once.
    before = len(checks_made())
    page_call(c, "updateSettings", {"updateMode": "notify"})
    time.sleep(3)
    s = state(c)
    check("the answer Notify is stored and shown", s["state"]["mode"] == "notify")
    check("with an update ready, Notify does not check again", len(checks_made()) == before, f"{before} -> {len(checks_made())}")

# ---- Run 2: Notify, a ready update from the last run ----
with started("installer") as c:
    s = wait_state(c, ("ready",), 10)
    check("at the next start, Notify keeps the update ready, not installed", s["state"]["state"] == "ready" and s["state"]["version"] == "0.2.0", str(s["state"]["state"]))
    check("still running the old version", s["state"]["current"] == "0.1.0")

# A broken stored package is never installed: the signature check at the restore fails.
pending_bin = os.path.join(CONFIG_DIR, "update", "pending.bin")
with open(pending_bin, "r+b") as f:
    f.seek(100)
    f.write(b"tampered")

# ---- Run 3: Notify, the changed package goes, a fresh check at start, bad signatures ----
before = len(checks_made())
with started("installer") as c:
    check("a changed stored package fails its check at start and goes", not os.path.exists(pending_bin), str(os.listdir(os.path.dirname(pending_bin))))
    s = wait_state(c, ("available", "error"), 20)
    check("Notify checks by itself at start", len(checks_made()) == before + 1 and s["state"]["state"] == "available", f"{before} -> {len(checks_made())} {s['state']['state']}")
    serve_manifest(manifest(signature=wrong_version_sig))
    page_call(c, "updateCommand", {"action": "check"})
    wait_state(c, ("available", "error"))
    page_call(c, "updateCommand", {"action": "download"})
    s = wait_state(c, ("ready", "error"))
    check("a signature for another version is refused", s["state"]["state"] == "error" and s["pending"] is None, str(s["state"]))
    check("the error is a short text for the user", s["state"]["error"] == "The update has no valid signature, so Zettelblock did not install it.", str(s["state"]["error"]))
    check("errorCode badSignature", s["state"]["errorCode"] == "badSignature", str(s["state"]["errorCode"]))
    serve_manifest(manifest(version="0.1.0"))
    page_call(c, "updateCommand", {"action": "check"})
    s = wait_state(c, ("upToDate", "error"))
    check("the same version: up to date, the error and its code cleared", s["state"]["state"] == "upToDate" and s["state"]["error"] is None and s["state"]["errorCode"] is None, str(s["state"]))
    routes.pop("/k/latest.json")
    page_call(c, "updateCommand", {"action": "check"})
    s = wait_state(c, ("error",))
    check("no answer from the server: an error for the user", s["state"]["state"] == "error" and s["state"]["error"], str(s["state"]["error"]))
    check("errorCode noUpdate for a missing latest.json", s["state"]["errorCode"] == "noUpdate", str(s["state"]["errorCode"]))
    serve_manifest(manifest())

# ---- Run 4: a portable copy in Automatic mode ----
with started("portable") as c:
    page_call(c, "updateSettings", {"updateMode": "automatic"})
    s = wait_state(c, ("available", "error"), 20)
    check("portable: available with a download link, no download", s["state"]["state"] == "available" and s["state"]["canInstall"] is False and s["state"]["downloadUrl"] == "https://zettelblock.app/#download" and s["pending"] is None, str(s["state"]))
    r = page_call(c, "updateCommand", {"action": "download"})
    check("portable: download is refused with a reason", str(r).startswith("ERR") and "cannot install" in r, str(r))
    r = page_call(c, "updateCommand", {"action": "restart"})
    check("restart without a ready update is refused", str(r).startswith("ERR"), str(r))

server.shutdown()
print("FAILS:", fails)
sys.exit(zbtest.exit_code())
