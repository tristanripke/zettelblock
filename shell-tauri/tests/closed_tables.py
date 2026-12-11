"""Live check of the closed tables (ARCHITECTURE.md 15), debug build: the table sizes of a file
outlive its tab. A closed tab keeps the `tables` of its view state. An open of the file,
also after a restart, gets them back.

The check cannot drag a border (no mouse input). It posts the view state that the page
sends after a drag (postFromEditor), then closes and opens the file through zblock, and
reads the open message and the column width that the page draws.

    npm run build (in web), then cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/closed_tables.py
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ZBLOCK = zbtest.zblock_path()
INSTANCE = zbtest.unique_instance("closedtables")
ENV = zbtest.app_env(INSTANCE)
FOLDER = zbtest.config_folder(INSTANCE)
KEY = "0|| name | value |"
SIZES = {"w": [260, None], "h": [None, None, None]}


def zb(*args):
    r = subprocess.run([ZBLOCK, *args], env=ENV, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return r.returncode, r.stdout.strip() + r.stderr.strip()


def until(test, seconds=10.0):
    return zbtest.until(test, seconds, step=0.1)


def opens(c, path):
    return [m for m in c.call("debug", {"action": "posted", "type": "open"})["messages"] if m.get("path") == path]


def first_width(c):
    """The drawn width of the first column of the first table, or None."""
    js = ("const t = document.querySelector('.cm-editor table'); if (!t) return null;"
          " const col = t.querySelector('col'); const cell = t.querySelector('th, td');"
          " return Math.round((col && parseFloat(col.style.width)) || (cell ? cell.getBoundingClientRect().width : 0));")
    try:
        return json.loads(zbtest.page_eval(c, "JSON.stringify((() => { %s })())" % js))
    except Exception:
        return None


work = zbtest.work_folder("closedtables")
doc = os.path.join(work, "table.md")
with open(doc, "w", encoding="utf-8", newline="\n") as f:
    f.write("# T\n\n| name | value |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n")
other = os.path.join(work, "other.md")
with open(other, "w", encoding="utf-8", newline="\n") as f:
    f.write("# other\n")

try:
    # The first start keeps its folders: the restart must find the closed tables in its settings.
    with zbtest.app(INSTANCE, doc, other, timeout=90, keep_settings=True) as (proc, c):
        until(lambda: zbtest.tab_of(c, doc) and zbtest.tab_of(c, other), 60)
        time.sleep(1.0)
        auto = first_width(c)
        tab = zbtest.tab_of(c, doc)
        # What the page sends after the user drags the first column border.
        c.call("debug", {"action": "postFromEditor", "message": {"type": "viewState", "docId": tab, "state": {"scroll": 40, "tables": {KEY: SIZES}}}})
        time.sleep(0.3)
        code, out = zb("close", doc)
        check("the tab closes", code == 0, out[:80])
        time.sleep(1.5)
        settings = json.load(open(os.path.join(FOLDER, "settings.json"), encoding="utf-8"))
        kept = settings.get("closedTables", {})
        entry = next((v for k, v in kept.items() if os.path.normcase(k) == os.path.normcase(doc)), None)
        check("settings.json keeps the tables of the closed file", entry is not None and entry.get("tables") == {KEY: SIZES} and "scroll" not in entry, str(entry)[:120])
        # --focus: the reopened file is the shown tab, so its table is the one that the page draws.
        zb("open", doc, "--focus")
        check("reopen: the open message brings the tables back, without scroll", until(lambda: any((m.get("viewState") or {}).get("tables") == {KEY: SIZES} and "scroll" not in m["viewState"] for m in opens(c, doc))), str([m.get("viewState") for m in opens(c, doc)][-1:]))
        time.sleep(1.0)
        drawn = first_width(c)
        check("the page draws the kept width", drawn is not None and abs(drawn - 260) <= 2, f"{drawn} (automatic was {auto})")
        time.sleep(1.5)
        settings = json.load(open(os.path.join(FOLDER, "settings.json"), encoding="utf-8"))
        check("the open tab owns the sizes: the closed entry is gone", not any(os.path.normcase(k) == os.path.normcase(doc) for k in settings.get("closedTables", {})))
        # Close it again for the restart part.
        c.call("debug", {"action": "postFromEditor", "message": {"type": "viewState", "docId": zbtest.tab_of(c, doc), "state": {"tables": {KEY: SIZES}}}})
        time.sleep(0.3)
        zb("close", doc)
        time.sleep(1.5)

    time.sleep(0.5)
    with zbtest.app(INSTANCE, timeout=90) as (proc, c):
        until(lambda: zbtest.tab_of(c, other), 60)
        time.sleep(1.0)
        check("after a restart the closed file is not open", zbtest.tab_of(c, doc) is None)
        zb("open", doc, "--focus")
        check("after a restart, reopen brings the tables back", until(lambda: any((m.get("viewState") or {}).get("tables") == {KEY: SIZES} for m in opens(c, doc))))
        time.sleep(1.0)
        drawn = first_width(c)
        check("after a restart the page draws the kept width", drawn is not None and abs(drawn - 260) <= 2, str(drawn))
finally:
    # The folders of the first start stay for the restart. Should the script stop in between, they go here.
    zbtest.remove_instance_folders(INSTANCE)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
