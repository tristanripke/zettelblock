"""Live check of untitled tabs in the app's state folder (ARCHITECTURE.md 3.2), debug build.

Unsaved files keep their text in the application state, not on disk. The text must
survive restarts and shutdown, and a closing confirmation is shown for unsaved files.
The real app, zblock and page, with a normal quit and with a killed process. It sends
no key input.

At the end, the page's own autosave against a hard end of the app, as a Windows shutdown or a
crash ends it: an edit made through the page's change path, as typing makes it, is in the file and in
the untitled tab's copy when the app is killed 600 ms later (twice the autosave delay). A round
killed 50 ms after the edit is printed, not judged: it shows the moment that such an end can lose.

    npm run build (in web), then cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/unsaved.py
"""
import glob
import json
import os
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ZBLOCK = zbtest.zblock_path()
INSTANCE = zbtest.unique_instance("unsaved")
ENV = zbtest.app_env(INSTANCE)
FOLDER = zbtest.config_folder(INSTANCE)
STORE = os.path.join(FOLDER, "unsaved")
# A text that must never reach a log or settings.json.
MARKER = "MARKER-TEXT-3141"


def zb(*args, stdin=None):
    r = subprocess.run([ZBLOCK, *args], env=ENV, input=stdin, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


def tabs():
    return json.loads(zb("tabs", "--json")[1])


def copies():
    out = {}
    for path in glob.glob(os.path.join(STORE, "*.json")):
        # On Windows the Shell's rename can hold the file for a moment: try again.
        for _ in range(50):
            try:
                with open(path, encoding="utf-8") as f:
                    out[os.path.basename(path)] = json.load(f)
                break
            except FileNotFoundError:
                break
            except (PermissionError, json.JSONDecodeError):
                time.sleep(0.02)
    return out


def wait_copy(text, seconds=4.0):
    end = time.time() + seconds
    while time.time() < end:
        if any(text in d["text"] for d in copies().values()):
            return True
        time.sleep(0.02)
    return False


def new_untitled():
    """A new untitled tab, whatever is focused. Its id, from zblock's answer "new <id> ...": the tab
    waits in the background, so it is not the active tab."""
    code, out, err = zb("new")
    assert code == 0 and out.startswith("new "), err
    return out.split()[1]


def by_title(title):
    return next((t for t in tabs()["tabs"] if t["title"] == title), None)


def page_call(c, method, params):
    zbtest.page_eval(c, "window.__zbP = undefined; window.zettelblock.shellCall(%s, %s)"
                     ".then(r => window.__zbP = JSON.stringify(r), e => window.__zbP = 'ERR ' + String(e && e.message || e)); 0"
                     % (json.dumps(method), json.dumps(params)))
    for _ in range(100):
        r = zbtest.page_eval(c, "window.__zbP === undefined ? null : window.__zbP")
        if r is not None:
            return r
        time.sleep(0.03)
    return None


def dialogs(c):
    return c.call("debug", {"action": "posted", "type": "dialog"})["messages"]


def user_close(c, tab):
    """The close of the page's own controls. It does not wait: the Shell asks first."""
    zbtest.page_eval(c, "void window.zettelblock.shellCall('closeTab', { tabId: %s }).catch(() => undefined); 0" % json.dumps(tab))


def answer_next_dialog(c, count_before, choice):
    """Waits for a new dialog, then answers as the page does. The dialog, or None."""
    for _ in range(150):
        list_ = dialogs(c)
        if len(list_) > count_before:
            c.call("debug", {"action": "postFromEditor", "message": {"type": "dialogResult", "dialogId": list_[-1]["dialogId"], "choice": choice}})
            return list_[-1]
        time.sleep(0.03)
    return None


work = zbtest.work_folder("unsaved")
names = {n: os.path.join(work, n + ".md") for n in "ab"}
for n, path in names.items():
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"# {n}\n")


def page_edit(c, tab, text):
    """Adds text at the end of the tab's editor through the page's own change path, as a key press
    does (a transaction with userEvent input.type), so the page's autosave timer and the untitled
    tab's copy follow as they do after typing. False when the page has no editor for the tab."""
    return zbtest.page_eval(c, "(() => { const d = window.zettelblock.docs.get(%s); if (!d) return false; const v = d.view; "
                               "v.dispatch({ changes: { from: v.state.doc.length, insert: %s }, userEvent: 'input.type' }); return true; })()"
                            % (json.dumps(tab), json.dumps(text)))


def autosave_round(delay_ms):
    """One round: an edit in a file tab and in an untitled tab that already has text, through the
    page, then the app killed delay_ms after the edits. Gives (the file's text on disk, the texts of the
    untitled copies, whether the page took both edits, the ms from the edits to the kill)."""
    path = os.path.join(work, f"autosave{delay_ms}.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("# autosave\n")
    marker = f"AUTOSAVE-{delay_ms}"
    with zbtest.app(INSTANCE, path, timeout=90, keep_settings=True) as (proc, c):
        zbtest.until(lambda: zbtest.tab_of(c, path), 60)
        zbtest.until(lambda: page_ready(c), 60)
        file_tab = zbtest.tab_of(c, path)
        untitled = new_untitled()
        # An untitled tab that turns from empty to text is sent at once, so this one has text first:
        # the edit below then waits for the autosave delay, as a file tab's does.
        zb("insert", untitled, "--at", "end", stdin=f"{marker} seed\n")
        wait_copy(f"{marker} seed")
        tree = zbtest.process_tree(proc.pid)
        took = page_edit(c, file_tab, f"{marker} file\n") is True
        took = page_edit(c, untitled, f"{marker} copy\n") is True and took
        edited = time.monotonic()
        time.sleep(max(0.0, edited + delay_ms / 1000 - time.monotonic()))
        zbtest.kill_own(proc)
        waited = (time.monotonic() - edited) * 1000
        c.close()
        proc.wait(20)
    zbtest.wait_ended(tree, 20)
    on_disk = first_read(path) or ""
    texts = [d["text"] for d in copies().values() if marker in d["text"]]
    return on_disk, texts, took, waited


def page_ready(c):
    try:
        return zbtest.page_eval(c, "!!window.zettelblock")
    except RuntimeError:
        return False  # the editor is not ready yet


def started(c, label):
    """Waits until the app shows the first file and its page has loaded. A start whose page does not
    load ends the test here, as every later check needs the page."""
    ok = zbtest.until(lambda: zbtest.tab_of(c, names["a"]), 60) and zbtest.until(lambda: page_ready(c), 60)
    check(f"{label}: the app shows the first file and its page", ok)
    if not ok:
        raise SystemExit(f"{label}: the app did not show the first file and its page within 60 s.")


def first_read(path, seconds=10.0):
    """The first text of a file that a reply says is written. On Windows the app's atomic write holds
    the new file for a moment with delete access, and a reader without delete sharing (Python's open)
    gets a PermissionError then: only that is waited for, up to seconds. The write renames a complete
    file into place, so a file that is not there is not written, and gives None at once, as does a
    file that stays held."""
    end = time.time() + seconds
    while True:
        try:
            with open(path, encoding="utf-8") as f:
                return f.read()
        except FileNotFoundError:
            return None
        except PermissionError:
            if time.time() > end:
                return None
        time.sleep(0.05)


def without(node):
    """The settings without any mention of the newest tab (see the kill below)."""
    if isinstance(node, list):
        return [without(x) for x in node if x != reference]
    if isinstance(node, dict):
        return {k: (None if v == reference else without(v)) for k, v in node.items() if k != reference}
    return node


# The first start keeps the app's output, which must hold no document text. It goes to a file, not a
# pipe: a pipe that nobody reads fills up, and then the app would wait on it.
log = open(os.path.join(work, "app-output.txt"), "w+b")
try:
    # Each start keeps the folders of the instance: the next start must find the copies and the tabs.
    with zbtest.app(INSTANCE, names["a"], timeout=90, keep_settings=True, stdout=log, stderr=subprocess.STDOUT) as (proc, c):
        started(c, "start 1")
        # Empty: nothing behind.
        first = new_untitled()
        time.sleep(0.8)
        check("an empty untitled tab has no copy", copies() == {}, str(list(copies())))
        t = next(x for x in tabs()["tabs"] if x["tabId"] == first)
        check("an empty untitled tab has no dot", t["dirty"] is False, str(t))
        before = len(dialogs(c))
        code, _, err = zb("close", first)
        check("an agent closes an empty untitled tab", code == 0, err)
        check("that asks nothing", len(dialogs(c)) == before)
        check("it leaves nothing", copies() == {})
        empty = new_untitled()
        time.sleep(0.5)
        before = len(dialogs(c))
        user_close(c, empty)
        time.sleep(0.6)
        check("the user closes an empty untitled tab with no question", len(dialogs(c)) == before and not any(x["tabId"] == empty for x in tabs()["tabs"]))

        # Text: a copy, shortly after typing stops, with the dot.
        u1 = new_untitled()
        title1 = next(x for x in tabs()["tabs"] if x["tabId"] == u1)["title"]
        code, _, err = zb("insert", u1, "--at", "end", stdin=f"# One\n\n{MARKER} one\n")
        check("an agent writes into the untitled tab", code == 0, err)
        start_wait = time.time()
        came = wait_copy(MARKER + " one")
        check("the copy comes shortly after the edit", came, f"{time.time() - start_wait:.2f} s")
        if not came:
            raise SystemExit("No copy came: does the page send changed for an untitled tab? Build the page first.")
        doc = next(iter(copies().values()))
        check("the copy has the name and the mode", doc["name"] == title1 and doc["mode"] == "markdown", str({k: doc[k] for k in ("name", "mode")}))
        check("an untitled tab with text has the dot", next(x for x in tabs()["tabs"] if x["tabId"] == u1)["dirty"] is True)
        time.sleep(0.6)
        check("the dot stays after the copy is written", next(x for x in tabs()["tabs"] if x["tabId"] == u1)["dirty"] is True)
        code, out, err = zb("read", u1)
        check("zblock reads it by tab id", code == 0 and MARKER in out, err)
        if os.name != "nt":
            check("the folder and the file are only for the user", oct(os.stat(STORE).st_mode & 0o777) == "0o700" and all(oct(os.stat(p).st_mode & 0o777) == "0o600" for p in glob.glob(os.path.join(STORE, "*.json"))))

        # An agent never discards it and never opens a dialog.
        before = len(dialogs(c))
        code, _, err = zb("close", u1)
        check("zblock close refuses unsaved text", code == 1 and "unsaved text" in err and "Save it to a path" in err, f"{code} {err}")
        check("the tab and the copy stay", any(x["tabId"] == u1 for x in tabs()["tabs"]) and wait_copy(MARKER + " one", 0.2))
        calls = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "unsaved.py", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "close_tab", "arguments": {"tabId": u1}}},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "read_document", "arguments": {"tabId": u1}}},
        ]
        mcp = subprocess.run([ZBLOCK, "mcp"], env=ENV, input="".join(json.dumps(x) + "\n" for x in calls), capture_output=True, text=True, encoding="utf-8", timeout=60)
        answers = {m.get("id"): m for m in map(json.loads, mcp.stdout.splitlines())}
        check("MCP close_tab refuses unsaved text", answers[2]["result"].get("isError") is True and "unsaved text" in answers[2]["result"]["content"][0]["text"], str(answers[2])[:140])
        check("MCP reads it by tab id", MARKER in answers[3]["result"]["content"][0]["text"])
        check("neither one opened a dialog", len(dialogs(c)) == before)

        # The user's close asks. Cancel keeps everything.
        before = len(dialogs(c))
        user_close(c, u1)
        shown = answer_next_dialog(c, before, "cancel")
        check("the user's close asks", shown is not None and shown.get("kind") == "unsavedClose", str(shown))
        time.sleep(0.3)
        check("Cancel keeps the tab and the copy", any(x["tabId"] == u1 for x in tabs()["tabs"]) and wait_copy(MARKER + " one", 0.2))

        # Don't save deletes the copy.
        u2 = new_untitled()
        zb("insert", u2, "--at", "end", stdin=f"{MARKER} two\n")
        check("a second copy", wait_copy(MARKER + " two"))
        before = len(dialogs(c))
        user_close(c, u2)
        answer_next_dialog(c, before, "discard")
        time.sleep(0.4)
        check("Don't save deletes the copy", not any("two" in d["text"] for d in copies().values()), str(list(copies())))
        check("Don't save closes the tab", not any(x["tabId"] == u2 for x in tabs()["tabs"]))

        # Emptied text deletes the copy, and the tab stays.
        u3 = new_untitled()
        zb("insert", u3, "--at", "end", stdin=f"{MARKER} three\n")
        check("a third copy", wait_copy(MARKER + " three"))
        zb("set-text", u3, stdin="")
        time.sleep(0.8)
        check("emptied text deletes the copy", not any("three" in d["text"] for d in copies().values()))
        check("emptied text ends the dot", next(x for x in tabs()["tabs"] if x["tabId"] == u3)["dirty"] is False)
        # Emptying a tab must not be a way for an agent to discard text.
        code, _, err = zb("close", u3)
        check("an agent cannot close a tab it emptied", code == 1 and "unsaved text" in err, f"{code} {err}")
        fast = new_untitled()
        zb("insert", fast, "--at", "end", stdin=f"{MARKER} fast\n")
        zb("set-text", fast, stdin="")
        code, _, err = zb("close", fast)
        check("also when it is emptied before the autosave delay", code == 1 and "unsaved text" in err, f"{code} {err}")
        before = len(dialogs(c))
        user_close(c, u3)
        user_close(c, fast)
        time.sleep(0.8)
        check("the user still closes an emptied tab with no question", len(dialogs(c)) == before and not any(x["tabId"] in (u3, fast) for x in tabs()["tabs"]))

        # Save moves it to a real file.
        u4 = new_untitled()
        zb("insert", u4, "--at", "end", stdin=f"{MARKER} four\n")
        check("a fourth copy", wait_copy(MARKER + " four"))
        target = os.path.join(work, "saved.md")
        c.call("save", {"tabId": u4, "path": target})
        # The save answers after its write, so the first text read must hold the edit. The wait is only
        # for a file that is still held.
        saved = first_read(target)
        check("Save writes the real file", MARKER + " four" in (saved or ""), str(saved)[:60])
        check("Save deletes the copy", zbtest.until(lambda: not any("four" in d["text"] for d in copies().values()), 5))
        tab4 = lambda: next(x for x in tabs()["tabs"] if x["tabId"] == u4)  # noqa: E731
        check("Save ends the dot", zbtest.until(lambda: tab4()["path"] == target and tab4()["dirty"] is False, 5), str(tab4()))

        # A pane with only an untitled tab, and a pane in the middle of the order.
        state = c.call("debug", {"action": "posted", "type": "tabState"})["messages"][-1]

        def pane_of(node, tab):
            if node["type"] == "pane":
                return node["id"] if tab in node["tabIds"] else None
            return next((p for p in (pane_of(k, tab) for k in node["children"]) if p), None)
        r = page_call(c, "paneMoveTab", {"tabId": u1, "paneId": pane_of(state["layout"], u1), "side": "right"})
        check("an untitled tab can have its own pane", r == '{"ok":true}', str(r))
        zb("insert", u1, "--at", "end", stdin=f"{MARKER} after the move\n")
        check("the copy has the new text", wait_copy(MARKER + " after the move"))
        zb("mode", u1, "plain")
        time.sleep(0.2)
        check("the copy has the new mode", next(iter(copies().values()))["mode"] == "plain", str(next(iter(copies().values()))["mode"]))
        # The cursor comes back through the view state, by the name of the copy in the settings.
        zb("select", u1, "1:3")
        time.sleep(1.2)
        before = tabs()
        want_panes = sorted(p["position"] for p in before["panes"])
        want_titles = [t["title"] for t in before["tabs"]]
        want_active = before["activeTabId"]
        d_before = len(dialogs(c))
        # The app and its web view, for the wait before the next start.
        tree = zbtest.process_tree(proc.pid)
        # A normal quit, as the block ends: it asks nothing, and the text stays. The app's own end is
        # read apart from the end of its web view, which WebView2 tears down after the app.
        ended = {}
        watcher = threading.Thread(target=lambda: (proc.wait(), ended.setdefault("app", time.time())), daemon=True)
        watcher.start()
        t0 = time.time()
    all_ended = time.time() - t0
    watcher.join(10)
    log.seek(0)
    output = log.read().decode("utf-8", errors="replace")
    app_ended = round(ended["app"] - t0, 1) if "app" in ended else None
    # The quit writes the copies of the unsaved tabs and the settings, well under a second on a quiet
    # machine. 8 s leaves room for a loaded one: a quit that takes longer is a window that the user
    # sees hang. The web view's own teardown is printed, not judged: it can take up to a minute or
    # two under load (zbtest.WEB_VIEW_WAIT), and the next start waits for it.
    check("a quit asks nothing, and the app ends within 8 s", app_ended is not None and app_ended < 8, f"{app_ended} s")
    print(f"the quit: the app ended after {app_ended} s, its web view after {all_ended:.1f} s", flush=True)
    check("the log has no document text", MARKER not in output, str(len(output)))
    check("settings.json has no document text", MARKER not in open(os.path.join(FOLDER, "settings.json"), encoding="utf-8").read())
    check("the copy is still there", len(copies()) == 1, str(list(copies())))

    # The next start in the same instance waits until the web view of this one has ended too.
    zbtest.wait_ended(tree)
    with zbtest.app(INSTANCE, names["a"], timeout=90, keep_settings=True, stdout=log, stderr=subprocess.STDOUT) as (proc, c):
        started(c, "start 2")
        # The tabs of the session open one after the other.
        zbtest.until(lambda: [t["title"] for t in tabs()["tabs"]] == want_titles, 30)
        r = tabs()
        check("after a quit: the same tabs in the same order", [t["title"] for t in r["tabs"]] == want_titles, f"{[t['title'] for t in r['tabs']]} / {want_titles}")
        check("after a quit: the same panes, also the one with only an untitled tab", sorted(p["position"] for p in r["panes"]) == want_panes, str(want_panes))
        u = by_title(title1)
        check("after a quit: the name and the dot", u is not None and u["dirty"] is True and u["path"] is None, str(u))
        uid = u["tabId"]
        code, out, _ = zb("read", uid)
        check("after a quit: the text", MARKER + " one" in out and MARKER + " after the move" in out, out[:80])
        check("after a quit: the mode", u["mode"] == "plain", u["mode"])
        code, out, err = zb("selection", uid, "--json")
        place = json.loads(out)["anchor"] if code == 0 else err
        check("after a quit: the cursor", code == 0 and place == {"line": 1, "column": 3}, str(place))
        check("the settings hold the view by the copy's name, not its text", MARKER not in open(os.path.join(FOLDER, "settings.json"), encoding="utf-8").read())
        pane = next(p for p in r["panes"] if uid in p["tabIds"])
        check("after a quit: alone in its pane", pane["tabIds"] == [uid], str(pane))
        shown = zbtest.page_eval(c, "document.querySelector('[data-tab=\"%s\"]').classList.contains('is-dirty')" % uid)
        check("after a quit: the page draws the dot", shown is True)

        # A killed process: an edit that reached the copy survives, and so does a tab that the
        # settings do not name yet. The block's own stop then finds the app gone.
        zb("insert", uid, "--at", "end", stdin=f"{MARKER} before the kill\n")
        check("an edit reaches the copy", wait_copy(MARKER + " before the kill"))
        orphan = new_untitled()
        orphan_title = next(x for x in tabs()["tabs"] if x["tabId"] == orphan)["title"]
        zb("insert", orphan, "--at", "end", stdin=f"{MARKER} orphan\n")
        check("the new tab has a copy", wait_copy(MARKER + " orphan", 2))
        pid = c.call("ping")["pid"]
        named = orphan_title
        orphan_key = next(k[:-5] for k, d in copies().items() if MARKER + " orphan" in d["text"])
        tree = zbtest.process_tree(pid)
        zbtest.kill_own(proc, pid)
        c.close()
        proc.wait(20)

    # A crash before the settings could name the newest tab: the timing cannot promise that
    # here, so take its name out of settings.json. The copy alone must bring the tab back.
    settings_file = os.path.join(FOLDER, "settings.json")
    saved = json.load(open(settings_file, encoding="utf-8"))
    reference = "unsaved:" + orphan_key
    with open(settings_file, "w", encoding="utf-8") as f:
        json.dump(without(saved), f)
    check("the settings do not name the newest tab now", reference not in open(settings_file, encoding="utf-8").read())

    # A killed app leaves its web view running for a while, and that holds the web view folder of the
    # instance: the next start waits until it has ended.
    zbtest.wait_ended(tree)
    with zbtest.app(INSTANCE, names["a"], timeout=90, keep_settings=True, stdout=log, stderr=subprocess.STDOUT) as (proc, c):
        started(c, "start 3")
        # The untitled tabs come back from their copies, one after the other.
        zbtest.until(lambda: by_title(title1) and by_title(named), 30)
        r = tabs()
        u = by_title(title1)
        code, out, _ = zb("read", u["tabId"])
        check("after a kill: the edit is there", MARKER + " before the kill" in out, out[-60:])
        o = by_title(named)
        check("after a kill: the newest tab is there", o is not None, str([t["title"] for t in r["tabs"]]))
        code, out, _ = zb("read", o["tabId"])
        check("after a kill: its text is there, with only the copy to go on", MARKER + " orphan" in out, out[:60])
        check("after a kill: no temporary file stays", glob.glob(os.path.join(STORE, "*.tmp")) == [])

        # A restored tab emptied by hand: the page's base is the stored text, so it calls this dirty.
        zb("set-text", o["tabId"], stdin="")
        time.sleep(0.8)
        now = next(x for x in tabs()["tabs"] if x["tabId"] == o["tabId"])
        check("a restored tab that is emptied loses the dot", now["dirty"] is False, str(now))
        check("the page draws no dot on it", zbtest.page_eval(c, "document.querySelector('[data-tab=\"%s\"]').classList.contains('is-dirty')" % o["tabId"]) is False)
        check("and its copy goes", not any("orphan" in d["text"] for d in copies().values()))
        r = tabs()

        # Another instance has its own folder.
        other = os.path.join(os.path.dirname(FOLDER), os.path.basename(FOLDER).replace(INSTANCE, INSTANCE + "x"), "unsaved")
        check("the store is per instance", STORE.endswith(os.path.join(os.path.basename(FOLDER), "unsaved")) and not os.path.exists(other))

        # Nothing goes behind, in the end.
        for t in r["tabs"]:
            if t["path"] is None:
                n = len(dialogs(c))
                user_close(c, t["tabId"])
                answer_next_dialog(c, n, "discard")
                time.sleep(0.3)
        check("after Don't save for all: the store is empty", copies() == {}, str(list(copies())))

        # The last tab of the window: the same question, and Cancel keeps it.
        for t in tabs()["tabs"]:
            zb("close", t["tabId"])
        last = tabs()["tabs"]
        check("one tab is left", len(last) == 1, str([t["title"] for t in last]))
        zb("insert", last[0]["tabId"], "--at", "end", stdin=f"{MARKER} last\n")
        check("the last tab has a copy", wait_copy(MARKER + " last"))
        code, _, err = zb("close", last[0]["tabId"])
        check("an agent cannot close the last tab with text", code == 1 and "unsaved text" in err, err)
        n = len(dialogs(c))
        user_close(c, last[0]["tabId"])
        shown = answer_next_dialog(c, n, "cancel")
        time.sleep(0.3)
        check("closing the last tab asks too, and Cancel keeps it", shown is not None and shown.get("kind") == "unsavedClose" and len(tabs()["tabs"]) == 1, str(shown))

    # The page's autosave against a hard end: the control round first, printed only.
    on_disk, texts, took, waited = autosave_round(50)
    print(f"NOTE killed {waited:.0f} ms after an edit in the page: the file has it: {'AUTOSAVE-50 file' in on_disk}, "
          f"the untitled copy has it: {any('AUTOSAVE-50 copy' in x for x in texts)}", flush=True)
    on_disk, texts, took, waited = autosave_round(600)
    check("the page took the edits in a file tab and an untitled tab", took)
    check("killed 600 ms after an edit in the page: the file holds the edit", "AUTOSAVE-600 file" in on_disk, f"{waited:.0f} ms, {on_disk[-80:]!r}")
    check("killed 600 ms after an edit in the page: the untitled copy holds the edit",
          any("AUTOSAVE-600 copy" in x for x in texts), f"{waited:.0f} ms, {[x[-60:] for x in texts]}")
    with zbtest.app(INSTANCE, timeout=90, keep_settings=True) as (proc, c):
        zbtest.until(lambda: page_ready(c), 60)
        back = zbtest.until(lambda: any("AUTOSAVE-600 copy" in (zb("read", x["tabId"])[1]) for x in tabs()["tabs"]), 30)
        check("after the kill, a new start shows the untitled tab with the edit", back, str([x["title"] for x in tabs()["tabs"]]))
finally:
    # The output file closes on every path, so the temporary folder can go.
    log.close()
    # Each start kept the folders for the next one. They go here, also when the script stops early.
    zbtest.remove_instance_folders(INSTANCE)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
