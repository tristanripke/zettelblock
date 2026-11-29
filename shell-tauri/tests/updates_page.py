"""Live check of the updater UI on the page (ARCHITECTURE.md 19.5), Windows, debug build.

The Shell side is shell-tauri/tests/updates.py. This one clicks the page as a user would, against the same kind of
setup: a throwaway key, a local update server, a debug build in its own target folder. It never touches the real
key or server, and it never installs. It shares the build folder of updates.py, so the two do not run at the same
time. Each run of the app is a fresh instance with its own settings. Build the page first:

    cd web && npm run build
    python shell-tauri/tests/updates_page.py
"""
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
PORT = 47622
BASE = f"http://127.0.0.1:{PORT}"
TARGET = os.path.join(tempfile.gettempdir(), "zb-updtest-target")
APP = os.path.join(TARGET, "debug", "zettelblock.exe")
NPX = "npx.cmd" if os.name == "nt" else "npx"


work = zbtest.work_folder("updpage")
key = os.path.join(work, "test.key")
subprocess.run([NPX, "tauri", "signer", "generate", "--ci", "-p", "", "-w", key], cwd=ROOT, check=True, capture_output=True)
pubkey = open(key + ".pub", encoding="utf-8").read().strip()


def signed(version, name, body):
    path = os.path.join(work, name)
    with open(path, "wb") as f:
        f.write(body)
    subprocess.run([NPX, "tauri", "signer", "sign", "-f", key, "-p", "", "--app-version", version, path], cwd=ROOT, check=True, capture_output=True)
    return open(path + ".sig", encoding="utf-8").read().strip()


package = os.urandom(200_000)
good_sig = signed("0.2.0", "update-0.2.0.exe", package)
bad_sig = signed("0.1.5", "update-0.1.5.exe", package)
routes = {f"/files/0.2.0/update-0.2.0.exe": (200, package)}


def serve(version="0.2.0", signature=None):
    routes["/k/latest.json"] = (200, json.dumps({
        "version": version,
        "notes": "**New:** the English notes.",
        "notes_de": "**Neu:** die deutschen Hinweise.",
        "pub_date": "2026-11-02T12:00:00Z",
        "platforms": {"windows-x86_64": {"signature": signature or good_sig, "url": f"{BASE}/files/0.2.0/update-0.2.0.exe"}},
    }).encode())


requests = []
T0 = time.time()


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        requests.append(f"{time.time() - T0:.1f} {self.path}")
        status, body = routes.get(self.path, (404, b"not found"))
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
serve()

config = {"plugins": {"updater": {"endpoints": [f"{BASE}/k/latest.json"], "pubkey": pubkey, "dangerousInsecureTransportProtocol": True}}}
build = subprocess.run(["cargo", "build", "-p", "zettelblock-app"], cwd=ROOT, env=dict(os.environ, CARGO_TARGET_DIR=TARGET, TAURI_CONFIG=json.dumps(config)), capture_output=True, text=True)
if build.returncode != 0:
    print(build.stderr[-2000:])
    sys.exit("The test build failed.")

docs = zbtest.work_folder("updpage-docs")
first_file = os.path.join(docs, "a.md")
open(first_file, "w").write("# a\n")
runs = 0


@contextmanager
def started(kind):
    """A fresh test instance each time: its own settings and update folder, with no answer yet."""
    global runs
    runs += 1
    instance = zbtest.instance_name(zbtest.unique_instance("updpage") + f"r{runs}")
    env = dict(os.environ, ZETTELBLOCK_TEST_INSTALL_KIND=kind)
    with zbtest.app(instance, first_file, program=APP, env=env, timeout=90) as (proc, c):
        for _ in range(600):
            if zbtest.tab_of(c, first_file):
                break
            time.sleep(0.1)
        yield c


def page(c, script):
    """A JSON value from the page."""
    return json.loads(zbtest.page_eval(c, "JSON.stringify((() => { %s })())" % script))


def until(c, script, seconds=20):
    """Wait until a page expression is true, and give its last value."""
    end = time.time() + seconds
    value = page(c, script)
    while not value.get("ok") and time.time() < end:
        time.sleep(0.2)
        value = page(c, script)
    return value


OPEN_UPDATES = "const zb = window.zettelblock; if (!zb.settings.isOpen) zb.settings.open('updates'); else zb.settings.show('updates'); return 1;"
UPDATES = """
const q = (s) => document.querySelector(s);
const status = q('.zb-settings-update, .zb-settings-ok, .zb-settings-error, .zb-settings-muted[role="status"]');
return {
  title: q('.zb-settings-update-title')?.textContent ?? null,
  notes: q('.zb-settings-notes')?.textContent ?? null,
  go: q('[data-fk="update-go"]')?.textContent ?? null,
  link: [...document.querySelectorAll('[data-row="updates"] ~ .zb-settings-update .zb-settings-link, .zb-settings-update .zb-settings-link')].map((b) => b.textContent)[0] ?? null,
  ok: !!q('.zb-settings-ok'),
  error: q('.zb-settings-error')?.textContent ?? null,
  checked: [...document.querySelectorAll('[data-row="update-mode"] input')].filter((i) => i.checked).map((i) => i.dataset.fk)[0] ?? null,
  cogDot: !!q('.zb-cog .zb-cog-dot'),
  navDot: !!q('[data-section="updates"] .zb-settings-dot'),
};
"""

# ---- A new install: the first-start question, then Notify ----
with started("installer") as c:
    shown = until(c, "return { ok: !!document.querySelector('.zb-firststart:not([hidden]) [data-fk=\"fs:notify\"]') };", 15)
    check("the first-start question shows", shown["ok"])
    check("before the answer, no dot", not page(c, UPDATES)["cogDot"])
    page(c, "document.querySelector('[data-fk=\"fs:notify\"]').click(); document.querySelector('[data-fk=\"fs:confirm\"]').click(); return 1;")
    s = until(c, "return { ok: !!document.querySelector('.zb-cog .zb-cog-dot') };", 20)
    check("Notify checks at once, and the cog gets the dot", s["ok"])
    page(c, OPEN_UPDATES)
    time.sleep(0.5)
    u = page(c, UPDATES)
    check("Settings, Updates: Notify is chosen", u["checked"] == "update-mode:notify", str(u["checked"]))
    check("the update and its English notes show", "0.2.0" in (u["title"] or "") and "the English notes" in (u["notes"] or ""), str(u))
    check("Updates in the navigation has the dot", u["navDot"])
    check("a Download and restart button", bool(u["go"]), str(u["go"]))
    page(c, "window.zettelblock.shellCall('updateSettings', { language: 'de' }); return 1;")
    time.sleep(0.8)
    u = page(c, UPDATES)
    check("in German the German notes show", "die deutschen Hinweise" in (u["notes"] or ""), str(u["notes"]))
    page(c, "window.zettelblock.shellCall('updateSettings', { language: 'system' }); return 1;")
    time.sleep(0.5)
    before = u["go"]
    clicked = f"{time.time() - T0:.1f}"
    page(c, "document.querySelector('[data-fk=\"update-go\"]').click(); return 1;")
    # Wait on the Shell, not on the page: while page evals of this test run back to back after a first-start
    # Notify check, the Shell sends the package request only once they stop.
    end = time.time() + 30
    while time.time() < end and c.call("debug", {"action": "updates"})["state"]["state"] not in ("ready", "error"):
        time.sleep(0.25)
    time.sleep(0.3)
    u = page(c, UPDATES)
    shell_state = c.call("debug", {"action": "updates"})["state"]
    page_state = page(c, "const u = window.zettelblock.ui.update; return u && { state: u.state, progress: u.progress, canInstall: u.canInstall };")
    check("after the download: ready, with a Restart button and the dot", bool(u["go"]) and u["go"] != before and u["cogDot"] and "0.2.0" in (u["title"] or ""), f"{u} shell {shell_state.get('state')} {shell_state.get('progress')} page {page_state}, clicked at {clicked} s, server requests {requests}")

# ---- A wrong signature, up to date, no server ----
with started("installer") as c:
    page(c, OPEN_UPDATES)
    serve(signature=bad_sig)
    page(c, "document.querySelector('[data-fk=\"update-check\"]').click(); return 1;")
    until(c, "return { ok: !!document.querySelector('[data-fk=\"update-go\"]') || !!document.querySelector('.zb-settings-error') };", 20)
    if page(c, "return !!document.querySelector('[data-fk=\"update-go\"]');"):
        page(c, "document.querySelector('[data-fk=\"update-go\"]').click(); return 1;")
    until(c, "return { ok: !!document.querySelector('.zb-settings-error') };", 30)
    u = page(c, UPDATES)
    check("a bad signature shows the Shell's error with Try again", bool(u["error"]) and "signature" in u["error"] and "Try again" in u["error"], str(u["error"]))
    serve(version="0.1.0")
    page(c, "document.querySelector('[data-fk=\"update-check\"]').click(); return 1;")
    until(c, "return { ok: !!document.querySelector('.zb-settings-ok') };", 20)
    u = page(c, UPDATES)
    check("the same version: up to date, and no dot", u["ok"] and not u["cogDot"], str(u))

# ---- A portable copy: a link to the download page, no Download button ----
serve()
with started("portable") as c:
    page(c, OPEN_UPDATES)
    page(c, "document.querySelector('[data-fk=\"update-check\"]').click(); return 1;")
    until(c, "return { ok: !!document.querySelector('.zb-settings-update-title') };", 20)
    u = page(c, UPDATES)
    check("portable: the update shows a link, not a Download button", bool(u["title"]) and u["go"] is None and bool(u["link"]), str(u))

server.shutdown()
print("FAILS:", fails)
sys.exit(zbtest.exit_code())
