"""Live check of the pane tree in the Shell, debug build.

Runs the real app and the real zblock on a separate instance. It sends no key
input. The page does not need to draw panes for this: the Shell owns the tree.

    cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/panes.py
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
INSTANCE = zbtest.unique_instance("panes")
ENV = zbtest.app_env(INSTANCE)


def zb(*args):
    r = subprocess.run([ZBLOCK, *args], env=ENV, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


def page_call(c, method, params):
    zbtest.page_eval(c, "window.__zbP = undefined; window.zettelblock.shellCall(%s, %s)"
                     ".then(r => window.__zbP = JSON.stringify(r), e => window.__zbP = 'ERR ' + String(e && e.message || e)); 0"
                     % (json.dumps(method), json.dumps(params)))
    for _ in range(200):
        r = zbtest.page_eval(c, "window.__zbP === undefined ? null : window.__zbP")
        if r is not None:
            return r
        time.sleep(0.03)
    return None


def listing():
    code, out, err = zb("tabs", "--json")
    return json.loads(out) if code == 0 else {"error": err}


def pane_with(name):
    return next((p for p in listing()["panes"] if any(t["title"] == name and t["tabId"] in p["tabIds"] for t in listing()["tabs"])), None)


def last_layout(c):
    states = c.call("debug", {"action": "posted", "type": "tabState"})["messages"]
    return states[-1] if states else {}


def pane_id(layout, tab_id):
    if layout["type"] == "pane":
        return layout["id"] if tab_id in layout["tabIds"] else None
    return next((p for p in (pane_id(k, tab_id) for k in layout["children"]) if p), None)


work = zbtest.work_folder("panes")
names = {n: os.path.join(work, n + ".md") for n in "abcdefgh"}
for n, path in names.items():
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"# {n}\n")


def started(c):
    """Waits until the app shows the first file."""
    for _ in range(600):
        if zbtest.tab_of(c, names["a"]):
            break
        time.sleep(0.1)


try:
    # The first start keeps its folders: the restart must find the panes in its settings.
    with zbtest.app(INSTANCE, names["a"], timeout=90, keep_settings=True) as (proc, c):
        started(c)
        # An agent's open waits in the background: the tab opens, and the active tab and the window
        # stay. --focus shows the last file, and only --front asks for the window.
        def window_requests():
            return c.call("debug", {"action": "windowRequests"})["activate"]

        before, asked = listing()["activeTabId"], window_requests()
        code, out, err = zb("open", names["g"])
        r = listing()
        check("a plain open waits in the background", code == 0 and r["activeTabId"] == before and any(t["path"] == names["g"] for t in r["tabs"]), f"{code} {err}")
        check("a plain open does not ask for the window", window_requests() == asked, str(window_requests()))
        code, out, err = zb("open", names["b"], names["c"], names["d"], names["e"], "--focus")
        e_tab = next(t["tabId"] for t in listing()["tabs"] if t["path"] == names["e"])
        check("--focus shows the last file", code == 0 and listing()["activeTabId"] == e_tab, err)
        check("--focus does not ask for the window", window_requests() == asked, str(window_requests()))
        code, out, err = zb("open", names["g"], "--front")
        g_tab = next(t["tabId"] for t in listing()["tabs"] if t["path"] == names["g"])
        check("--front shows the file and asks for the window once", code == 0 and listing()["activeTabId"] == g_tab and window_requests() == asked + 1, f"{window_requests()} {err}")
        zb("close", names["g"])
        zb("focus", names["e"])
        r = listing()
        check("one pane: whole window", [p["position"] for p in r["panes"]] == ["whole window"], str(r["panes"]))
        code, out, _ = zb("tabs")
        check("one pane: the plain list has no groups", "whole window" not in out and "showing" not in out, out[:60])
        code, out, _ = zb("panes")
        check("one pane: zblock panes names the whole window", out.startswith("whole window") and "(showing)" in out, out[:60])
        code, out, err = zb("read")
        check("one pane: a command with no file uses the active tab", code == 0 and out.startswith("# e"), out)

        before = listing()["activeTabId"]
        code, out, err = zb("open", names["b"], "--right", names["a"])
        check("open --right makes a pane", code == 0, err)
        r = listing()
        check("two panes: left and right", sorted(p["position"] for p in r["panes"]) == ["left", "right"], str([p["position"] for p in r["panes"]]))
        right = next(p for p in r["panes"] if p["position"] == "right")
        left = next(p for p in r["panes"] if p["position"] == "left")
        check("the moved tab shows in the new pane", len(right["tabIds"]) == 1 and right["showingTabId"] == right["tabIds"][0], str(right))
        check("a placed open keeps the user's pane and tab active", left["active"] and not right["active"] and r["activeTabId"] == before, f"{r['activeTabId']} {before}")
        zb("focus", names["b"])
        r = listing()
        right = next(p for p in r["panes"] if p["position"] == "right")
        check("zblock focus then shows the new pane", right["active"] and r["activeTabId"] == right["showingTabId"])
        code, out, _ = zb("panes")
        check("zblock panes groups by pane", "left\n" in out.replace("\r", "") and "right (active pane)" in out and "(showing)" in out, out[:80])
        code, out, _ = zb("tabs")
        check("zblock tabs stays a plain list", "active pane" not in out and "(showing)" not in out, out[:80])
        check("zblock tabs --json has the pane of each tab", all(t.get("pane") for t in listing()["tabs"]))

        # A command with no file lands in the focused tab, with any number of panes.
        code, out, err = zb("read")
        check("several panes: no file reads the focused tab", code == 0 and out.startswith("# b"), out or err)
        check("no file: stderr says which tab was used", "used the focused tab" in err and names["b"] in err, err)
        check("no file: stdout stays the exact text", out == "# b", repr(out))
        code, out, err = zb("read", "--json")
        check("no file: --json has focusedTab", json.loads(out).get("focusedTab", {}).get("path") == names["b"], out[:120])
        code, out, err = zb("outline", "--json")
        check("no file: other commands report it too", json.loads(out).get("focusedTab", {}).get("path") == names["b"], out[:120])
        code, out, err = zb("read", names["b"], "--json")
        check("a named file reports nothing", "focusedTab" not in json.loads(out) and err == "", err)
        code, out, err = zb("save")
        check("several panes: no file saves the focused tab", code == 0, err)
        zb("focus", names["a"])
        code, out, err = zb("read")
        check("the focused tab follows the focus to the other pane", code == 0 and out.startswith("# a"), out or err)
        zb("focus", names["b"])
        code, out, err = zb("read", names["c"])
        check("several panes: a named file works", code == 0 and out.startswith("# c"), out)
        code, out, err = zb("zoom", "100")
        check("several panes: an app-wide command still works", code == 0, err)

        code, out, err = zb("open", names["c"], "--below", names["b"], "--focus")
        r = listing()
        check("open --below nests a pane", code == 0 and sorted(p["position"] for p in r["panes"]) == ["left", "right, bottom", "right, top"], str([p["position"] for p in r["panes"]]))
        bottom = next(p for p in r["panes"] if p["position"] == "right, bottom")
        check("--focus: the new pane and its tab become active", bottom["active"] and r["activeTabId"] == bottom["showingTabId"], str(bottom))
        before = r["activeTabId"]
        code, out, err = zb("open", names["d"], "--with", names["b"])
        r = listing()
        top = next(p for p in r["panes"] if p["position"] == "right, top")
        check("open --with joins the pane", code == 0 and len(top["tabIds"]) == 2, str(top))
        check("open --with keeps the user's tab active", r["activeTabId"] == before, f"{r['activeTabId']} {before}")

        not_open = os.path.join(work, "nope.md")
        code, out, err = zb("open", names["e"], "--right", not_open)
        check("a reference that is not open lists the tabs", code == 1 and "is not open" in err and "Open tabs:" in err and names["a"] in err, err[:120])
        code, out, err = zb("open", names["b"], "--left", names["b"])
        check("the same file twice is refused", code == 1 and "two different files" in err, err)
        code, out, err = zb("open", names["c"], "--left", names["c"])
        check("the same file twice is refused, also when alone", code == 1 and "two different files" in err, err)

        # 3 across: left, and two more columns. A fourth has no room, and a new file stays unmade.
        zb("open", names["e"], "--right", names["a"])
        zb("open", names["f"], "--below", names["e"])
        check("three across", {p["position"].split(",")[0] for p in listing()["panes"]} == {"left", "middle", "right"}, str([p["position"] for p in listing()["panes"]]))
        made = os.path.join(work, "made.md")
        code, out, err = zb("open", made, "--create", "--right", names["a"])
        check("over the limit: refused", code == 1 and "limit is 3 panes across" in err, err)
        check("over the limit: no file is left behind", not os.path.exists(made))
        check("over the limit: no tab is left behind", not any(t["path"] == made for t in listing()["tabs"]))

        # What the page gets.
        state = last_layout(c)
        check("tabState has the layout", state.get("layout", {}).get("type") == "split", str(state.get("layout"))[:100])

        def flat(n):
            return n["tabIds"] if n["type"] == "pane" else [t for k in n["children"] for t in flat(k)]
        check("tabState.tabs is in tree order", [t["tabId"] for t in state["tabs"]] == flat(state["layout"]))

        # Page-only calls.
        tabs = {t["title"]: t["tabId"] for t in listing()["tabs"]}
        target = pane_id(state["layout"], tabs["a.md"])
        r = page_call(c, "paneMoveTab", {"tabId": tabs["d.md"], "paneId": target, "side": None, "index": 0})
        state = last_layout(c)
        check("paneMoveTab joins a pane at the index", r == '{"ok":true}' and flat(state["layout"])[0] == tabs["d.md"], str(r))
        r = page_call(c, "paneMoveTab", {"tabId": tabs["d.md"], "paneId": target, "side": "up"})
        check("paneMoveTab refuses a bad side", str(r).startswith("ERR") and "side" in r, str(r))
        other = pane_id(state["layout"], tabs["f.md"])
        r = page_call(c, "paneFocus", {"paneId": other})
        check("paneFocus makes the pane active", r == '{"ok":true}' and listing()["activeTabId"] == tabs["f.md"], str(r))
        split = last_layout(c)["layout"]["id"]
        r = page_call(c, "paneSizes", {"splitId": split, "sizes": [2, 1, 1]})
        check("paneSizes stores the sizes", r == '{"ok":true}' and last_layout(c)["layout"]["sizes"] == [2.0, 1.0, 1.0], str(r))
        r = page_call(c, "paneSizes", {"splitId": split, "sizes": [1]})
        check("paneSizes refuses a wrong count", str(r).startswith("ERR"), str(r))
        r = page_call(c, "panesCollapsed", {"collapsed": True})
        code, out, _ = zb("panes")
        check("panesCollapsed shows in zblock panes", r == '{"ok":true}' and "only the active pane shows" in out and listing()["collapsed"] is True, str(r))
        page_call(c, "panesCollapsed", {"collapsed": False})
        r = page_call(c, "fileDropPlace", {"dropId": "d999", "paneId": None, "side": None})
        check("fileDropPlace with an old drop id does nothing", r == '{"ok":false}', str(r))

        try:
            c.call("paneMoveTab", {"tabId": tabs["a.md"], "paneId": target})
            check("the pipe has no paneMoveTab", False)
        except RuntimeError as e:
            check("the pipe has no paneMoveTab", "Unknown method" in str(e), str(e))

        # MCP stays in step with the command line.
        calls = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "panes.py", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "open_files", "arguments": {"paths": [names["h"]], "place": {"side": "with", "path": names["a"]}, "focus": True}}},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "open_files", "arguments": {"paths": [names["h"]], "place": {"side": "right", "path": not_open}}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "read_document", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "list_panes", "arguments": {}}},
        ]
        mcp = subprocess.run([ZBLOCK, "mcp"], env=ENV, input="".join(json.dumps(x) + "\n" for x in calls), capture_output=True, text=True, encoding="utf-8", timeout=60)
        answers = {m.get("id"): m for m in map(json.loads, mcp.stdout.splitlines())}
        in_a = next(p for p in listing()["panes"] if any(t["path"] == names["a"] and t["tabId"] in p["tabIds"] for t in listing()["tabs"]))
        in_h = next(t["tabId"] for t in listing()["tabs"] if t["path"] == names["h"])
        check("MCP open_files with place joins the pane", not answers[2]["result"].get("isError") and in_h in in_a["tabIds"], str(answers[2])[:160])
        check("MCP open_files with place and focus true shows the file", listing()["activeTabId"] == in_h, str(listing()["activeTabId"]))
        check("MCP: a place that is not open is an error", answers[3]["result"].get("isError") is True and "is not open" in answers[3]["result"]["content"][0]["text"], str(answers[3])[:160])
        check("MCP: a tool with no file uses the focused tab", not answers[4]["result"].get("isError") and "# h" in answers[4]["result"]["content"][0]["text"], str(answers[4])[:160])
        check("MCP: a tool with no file reports the tab it used", json.loads(answers[4]["result"]["content"][0]["text"]).get("focusedTab", {}).get("path") == names["h"], str(answers[4])[:160])
        check("MCP: list_panes has the panes", not answers[5]["result"].get("isError") and "position" in answers[5]["result"]["content"][0]["text"], str(answers[5])[:160])

        # Switches.
        page_call(c, "setAgentPermissions", {"tabs": False})
        code, _, err = zb("panes")
        check("tabs off: zblock panes is off too", code == 3 and "turned off" in err, f"{code} {err}")
        code, out, err = zb("read")
        check("tabs off: no file still reads the focused tab", code == 0, err)
        code, _, err = zb("open", names["a"], "--right", not_open)
        check("tabs off: not open has no list", code == 1 and "is not open" in err and "Open tabs" not in err, err)
        page_call(c, "setAgentPermissions", {"tabs": True, "arrange": False})
        code, _, err = zb("open", names["a"], "--right", names["e"])
        check("arrange off: exit code 3", code == 3 and "turned off" in err, f"{code} {err}")
        code, _, err = zb("open", names["g"])
        check("arrange off: a plain open still works", code == 0, err)
        page_call(c, "setAgentPermissions", {"arrange": True})

        # Close rules, in the tree.
        zb("focus", names["e"])
        before = len(listing()["panes"])
        code, _, err = zb("close", names["e"])
        r = listing()
        check("closing the last tab of a pane removes the pane", code == 0 and len(r["panes"]) == before - 1, str([p["position"] for p in r["panes"]]))

        expected = [sorted(p["tabIds"]) for p in listing()["panes"]]
        sizes_before = {t["tabId"]: t["path"] for t in listing()["tabs"]}
        expected = sorted(sorted(sizes_before[i] for i in p) for p in expected)
        # Let the debounced save run.
        time.sleep(1.5)

    time.sleep(0.5)
    with zbtest.app(INSTANCE, names["a"], timeout=90) as (proc, c):
        started(c)
        r = listing()
        by_id = {t["tabId"]: t["path"] for t in r["tabs"]}
        got = sorted(sorted(by_id[i] for i in p["tabIds"]) for p in r["panes"])
        check("after a restart: the same panes with the same files", got == expected, f"{got} / {expected}")
        code, out, err = zb("read")
        check("after a restart: no file reads the focused tab", code == 0 and any(out.startswith("# " + n) for n in names), out or err)
        # Back to one pane: nothing stays saved.
        for t in list(r["tabs"]):
            if t["path"] != names["a"]:
                zb("close", t["tabId"])
        r = listing()
        check("after closing the others: one pane again", len(r["panes"]) == 1, str(r["panes"]))
        code, out, _ = zb("read")
        check("one pane again: no file uses the active tab", code == 0 and out.startswith("# a"), out)
        time.sleep(1.5)
        settings = json.load(open(os.path.join(zbtest.config_folder(INSTANCE), "settings.json"), encoding="utf-8"))
        check("one pane: settings hold no layout", "windows" not in settings, str(settings.get("windows"))[:80])
finally:
    # The folders of the first start stay for the restart. Should the script stop in between, they go here.
    zbtest.remove_instance_folders(INSTANCE)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
