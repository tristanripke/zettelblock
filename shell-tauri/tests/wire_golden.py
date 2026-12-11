"""Golden test of the wire format against a live debug app (ARCHITECTURE.md 7, 18.4, 19.4).

It records three contracts and compares them with the files in shell-tauri/tests/golden/
(the plain names hold Windows, another system adds its name, for example .darwin.json):
- control_replies.json: the reply of each control method, good calls and error paths.
- page_calls.json: the replies of the shellCall methods that the page may call.
- page_messages.json: one sample of each message type that the Shell posts to the page.
Tab ids, paths, process ids, versions, times and the state of the window are masked, so the
files hold only what is stable. ZETTELBLOCK_UPDATE_GOLDEN=1 writes the files instead.

The app runs its own instance (wiregolden), so it never touches the normal install, and it
starts with ZETTELBLOCK_NO_FOCUS=1, so its window never takes the keyboard focus.

    cd web && npm run build
    cd shell-tauri && cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/wire_golden.py --app shell-tauri/target/debug/zettelblock.exe
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import zbtest  # noqa: E402

GOLDEN = os.path.join(HERE, "golden")
# A fixed name, because the recorded host message holds it.
INSTANCE = "wiregolden"
# The largest file that the app opens (document_file::OPEN_LIMIT).
OPEN_LIMIT = 50 * 1024 * 1024

# Every type of message that the page handles. captionHover needs a real pointer over the
# maximize button of the window, so this test cannot make it.
MESSAGE_TYPES = [
    "host", "theme", "settings", "keymap", "layout", "settingsChanged", "tabState", "windowState",
    "updateState", "open", "show", "close", "mode", "external", "written", "writeFailed", "saved",
    "request", "command", "shellReply", "dialog", "fileDrag", "spellResult", "spellSuggestResult",
    "spellChanged", "recoveryDone",
]
NOT_CAPTURED = {"captionHover": "needs a real pointer over the maximize button"}
# The page sends spell checks and shellCalls of its own, so for these types the sample is
# the reply to the test's own request, found by its id.
# The page numbers its own shell calls from 1 and names its spell requests "r..." and "s...",
# so the requests of this test use ids that the page never uses, and each reply is the one
# to this test.
OWN_REQUEST = {"spellResult": ("reqId", "wg-spell"), "spellSuggestResult": ("reqId", "wg-suggest"), "shellReply": ("callId", 900007)}


class Client(zbtest.Client):
    """The control channel of the instance. A call without params sends none, as the recorded
    requests do, and an error names the method."""

    def __init__(self, timeout=60.0):
        super().__init__(INSTANCE, timeout)

    def call(self, method, params=None):
        reply = self.raw(method, params)
        if "error" in reply:
            raise RuntimeError(f"{method}: {reply['error']}")
        return reply["result"]


class Masker:
    """Replaces what changes from run to run with stable placeholders of the same type."""

    ID_KEYS = {"tabId", "docId", "activeTabId", "showingTabId", "reference"}
    # Values that change from run to run or from computer to computer. A masked value keeps its
    # type: a number becomes 0, a string a fixed text, a boolean false.
    VOLATILE = {"pid", "version", "current", "updatedFrom", "locale", "focused", "maximized", "fullscreen",
                "lastCheck", "checkedAt", "time", "mtime", "pubDate", "privacyNoticeSeen"}
    STRING_MASK = {"locale": "en-US", "version": "0.0.0", "current": "0.0.0"}

    def volatile(self, key, value):
        if isinstance(value, bool):
            return False
        if isinstance(value, (int, float)):
            return 0
        if isinstance(value, str):
            return self.STRING_MASK.get(key, "<" + key + ">")
        return value

    def __init__(self, work):
        self.work = work
        self.home = os.path.expanduser("~")
        self.ids = {}
        self.codes_shown = []

    def shown(self, text):
        if "(os error " in text:
            self.codes_shown.append(text)

    def tab(self, value):
        if value not in self.ids:
            self.ids[value] = f"<tab{len(self.ids) + 1}>"
        return self.ids[value]

    def text(self, s):
        for root, mark in ((self.work, "<work>"), (self.home, "<home>")):
            for form in (root, root.replace("\\", "/"), root.replace("\\", "\\\\")):
                s = s.replace(form, mark)
        return s.replace("\\", "/") if "<work>" in s or "<home>" in s else s

    def __call__(self, value, key=None):
        if isinstance(value, dict):
            if value.get("type") == "writeFailed" and isinstance(value.get("error"), str):
                self.shown(value["error"])
                value = dict(value, error="<system error>")
            return {k: self(v, k) for k, v in value.items()}
        if isinstance(value, list):
            if key in ("tabIds",):
                return [self.tab(v) if isinstance(v, str) else v for v in value]
            return [self(v, key) for v in value]
        if key in self.VOLATILE:
            return self.volatile(key, value)
        if key in self.ID_KEYS and isinstance(value, str):
            return self.tab(value)
        if isinstance(value, str):
            self.shown(value)
            if value in self.ids:
                return self.ids[value]
            return self.text(value)
        return value


def shape(value):
    """The types of a value, for a reply that depends on the computer (its languages, its agents)."""
    if isinstance(value, dict):
        return {k: shape(v) for k, v in value.items()}
    if isinstance(value, list):
        return [shape(value[0])] if value else []
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if value is None:
        return "null"
    return "string"


def compare(name, value, failures):
    # The files of Windows have the plain name. Another system has its own files, because the
    # window, the file URLs and the platform differ.
    if os.name != "nt":
        name = name.replace(".json", f".{sys.platform}.json")
    path = os.path.join(GOLDEN, name)
    text = json.dumps(value, indent=2, ensure_ascii=False) + "\n"
    if os.environ.get("ZETTELBLOCK_UPDATE_GOLDEN"):
        os.makedirs(GOLDEN, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        print(f"WROTE {name}")
        return
    with open(path, encoding="utf-8") as fh:
        expected = fh.read().replace("\r\n", "\n")
    if expected == text:
        print(f"PASS {name}")
        return
    for n, (a, b) in enumerate(zip(expected.splitlines(), text.splitlines()), 1):
        if a != b:
            print(f"FAIL {name}, line {n}\n  golden: {a}\n  actual: {b}")
            break
    else:
        print(f"FAIL {name}: the length differs")
    # The recording stays for a look, also when the difference does not come back.
    kept = os.path.join(tempfile.gettempdir(), f"zb-wiregolden-{time.strftime('%Y%m%d-%H%M%S')}-{name}")
    with open(kept, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    print(f"  the recording is in {kept}")
    old = json.loads(expected)
    if isinstance(old, dict) and isinstance(value, dict) and isinstance(old.get("messages"), dict):
        differ = [k for k in sorted(set(old["messages"]) | set(value["messages"])) if old["messages"].get(k) != value["messages"].get(k)]
        print(f"  the samples that differ: {differ}")
    elif isinstance(old, list) and isinstance(value, list):
        labels = [e.get("label") for e, f in zip(old, value) if e != f]
        print(f"  the first entries that differ: {labels[:3]}")
    failures.append(name)


def until(fn, timeout=10.0, step=0.05):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = fn()
        if value:
            return value
        time.sleep(step)
    return fn()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True)
    args = ap.parse_args()
    # A fresh start: the settings of an earlier run would change the replies.
    zbtest.remove_fixed_test_instance(INSTANCE)
    work = os.path.realpath(tempfile.mkdtemp(prefix="zb-wire-"))
    files = {
        "a.md": "# Title\n\nSome text.\n\n## Second\n\nMore text.\n",
        "b.txt": "plain text\n",
        "c.csv": "name,count\nx,1\n",
        "locked.md": "# Locked\n",
        "held.md": "# Held\n\nText.\n",
    }
    for name, text in files.items():
        with open(os.path.join(work, name), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
    a, b, c, locked, held = (os.path.join(work, n) for n in ("a.md", "b.txt", "c.csv", "locked.md", "held.md"))
    # Without the keyboard focus, so typing on the computer never reaches the test documents.
    env = dict(os.environ, ZETTELBLOCK_INSTANCE=INSTANCE, ZETTELBLOCK_NO_FOCUS="1")
    proc = subprocess.Popen([args.app], env=env, **zbtest.launch_options())
    mask = Masker(work)
    failures = []
    client = Client()
    try:
        until(lambda: client.call("debug", {"action": "eval", "script": "!!window.zettelblock"}).get("result"), 30)
        replies = []

        def record(label, method, params=None):
            reply = client.raw(method, params)
            replies.append({"label": label, "request": mask({"method": method, "params": params}), "reply": mask(reply)})
            return reply

        # A change of another program that a tab has not seen: the test hook holds the disk events,
        # the other program appends a line, and the tab gets an edit at its start.
        hold = lambda on: client.call("debug", {"action": "holdDiskEvents", "on": on})  # noqa: E731

        def written(tab, line=""):
            """The tab holds the line, and the disk holds the tab's text: no autosave is pending."""
            text = client.call("editor", {"tabId": tab, "op": "read"})["text"]
            try:
                with open(held, encoding="utf-8", newline="") as fh:
                    return line.strip() in text and fh.read().replace("\r\n", "\n") == text
            except OSError:
                return False  # the app replaces the file in this moment

        def autosave(tab, on):
            """The page's autosave timer of a tab: off, so that an edit waits for the flush of the
            next save or close, or back on. With the timer on, the autosave can find the change
            first, and the save then writes the merged text, so the recorded reply would depend on
            timing. Test only: the page's document keeps the method."""
            # It reaches into the page: the map window.zettelblock.docs and the method
            # Doc.scheduleAutosave of web/src/doc.ts. A rename there must change this too, and the
            # check below fails loudly when the method is gone, so the race cannot come back unseen.
            script = "delete d.scheduleAutosave" if on else "d.scheduleAutosave = () => {}"
            found = client.call("debug", {"action": "eval", "script": f"(d => {{ if (!d || typeof d.scheduleAutosave !== 'function') return false; {script}; return true; }})(window.zettelblock.docs.get({json.dumps(tab)}))"}).get("result")
            if not found:
                print("FAIL the page's document has no scheduleAutosave method: the held cases need it", flush=True)
                failures.append("autosave switch")

        def change_on_disk(tab, line):
            # The other program appends a line that the tab does not see. Then the tab gets an edit
            # with its autosave off, so the save or the close that follows flushes the edit, and that
            # flush finds the change: the same order in every run.
            hold(True)
            for _ in range(50):
                try:
                    with open(held, "a", encoding="utf-8", newline="\n") as fh:
                        fh.write(line)
                    break
                except PermissionError:
                    time.sleep(0.05)
            else:
                print(f"FAIL the other program could not write {line.strip()!r}: the file stayed locked", flush=True)
                failures.append(f"write {line.strip()}")
            autosave(tab, False)
            client.call("editor", {"tabId": tab, "op": "insert", "args": {"text": "Agent line.\n", "at": "start"}})

        def merged(tab, line):
            # The editor merged the change, and the merged text is on disk before the next case.
            hold(False)
            until(lambda: line.strip() in client.call("editor", {"tabId": tab, "op": "read"})["text"], 15)
            autosave(tab, True)
            client.call("editor", {"tabId": tab, "op": "flush"})
            if not until(lambda: written(tab, line), 15):
                print(f"FAIL the tab did not merge and write {line.strip()!r} within 15 s", flush=True)
                failures.append(f"merge {line.strip()}")

        # Good calls, in the order an agent makes them.
        record("ping", "ping")
        opened = record("open three files", "open", {"paths": [a, b, c]})
        tab_a, tab_b, tab_c = (t["tabId"] for t in opened["result"]["tabs"])
        record("list the tabs", "listTabs")
        record("resolve a path", "resolveTab", {"path": a})
        record("resolve the focused tab", "resolveTab", {})
        record("focus a tab", "focusTab", {"tabId": tab_a})
        record("read", "editor", {"tabId": tab_a, "op": "read"})
        record("outline", "editor", {"tabId": tab_a, "op": "outline"})
        record("set the selection", "editor", {"tabId": tab_a, "op": "setSelection", "args": {"anchor": {"line": 3, "column": 1}, "head": {"line": 3, "column": 5}}})
        record("get the selection", "editor", {"tabId": tab_a, "op": "getSelection"})
        record("scroll to a heading", "editor", {"tabId": tab_a, "op": "scrollTo", "args": {"heading": "Second"}})
        record("insert at the end", "editor", {"tabId": tab_a, "op": "insert", "args": {"text": "Added.\n", "at": "end"}})
        record("replace", "editor", {"tabId": tab_a, "op": "replace", "args": {"oldText": "Some text.", "newText": "Other text."}})
        record("save", "save", {"tabId": tab_a})
        record("set the view mode", "setViewMode", {"tabId": tab_b, "mode": "plain"})
        record("set the theme", "setTheme", {"mode": "light", "name": "moos"})
        record("set the content width", "setContentWidth", {"width": 900})
        record("get the settings", "getSettings")
        record("update the zoom", "updateSettings", {"zoom": 1.1})
        record("new sheet", "new", {"path": os.path.join(work, "new.md")})
        record("rename", "rename", {"tabId": tab_c, "name": "d.csv"})
        record("open beside a tab", "open", {"paths": [os.path.join(work, "e.md")], "create": True, "place": {"side": "right", "tabId": tab_a}})
        record("list the panes", "listTabs")
        record("window show", "window", {"action": "show"})

        # Error paths.
        record("an unknown method", "noSuchMethod")
        record("an unknown editor op", "editor", {"tabId": tab_a, "op": "noSuchOp"})
        record("no such tab", "focusTab", {"tabId": "no-such-tab"})
        record("a missing tabId", "focusTab", {})
        record("a missing file", "open", {"paths": [os.path.join(work, "missing.md")]})
        record("a folder", "open", {"paths": [work]})
        # Files that open refuses: bytes that are not text, and a file over the limit of 50 MB.
        not_text = os.path.join(work, "x.bin")
        with open(not_text, "wb") as fh:
            fh.write(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        record("a file that is not text", "open", {"paths": [not_text]})
        too_large = os.path.join(work, "big.log")
        with open(too_large, "wb") as fh:
            fh.truncate(OPEN_LIMIT + 1)
        record("a file over the limit", "open", {"paths": [too_large]})
        os.remove(too_large)
        record("a bad view mode", "setViewMode", {"tabId": tab_a, "mode": "source"})
        record("a table view for markdown", "setViewMode", {"tabId": tab_a, "mode": "table"})
        record("a bad theme", "setTheme", {"name": "neon"})
        record("a narrow width", "setContentWidth", {"width": 100})
        record("an unknown setting", "updateSettings", {"noSuchKey": 1})
        record("the agent switches", "updateSettings", {"agentPermissions": {"read": False}})
        record("the update mode", "updateSettings", {"updateMode": "off"})
        record("the highlight off", "updateSettings", {"flashSeconds": 0})
        record("a replace with no match", "editor", {"tabId": tab_a, "op": "replace", "args": {"oldText": "not in the text", "newText": "x"}})
        record("a whole-text replace with no tab", "editor", {"op": "setText", "args": {"text": "x"}})
        record("a rename to a path", "rename", {"tabId": tab_a, "name": "sub/x.md"})
        record("a bad window action", "window", {"action": "fly"})
        # A switch that is off: only the page changes the switches.
        page = lambda script: client.call("debug", {"action": "eval", "script": script}).get("result")  # noqa: E731
        page("window.zettelblock.shellCall('setAgentPermissions', { read: false }).then(() => 1)")
        until(lambda: client.call("getSettings")["agentPermissions"]["read"] is False)
        record("a switch that is off", "editor", {"tabId": tab_a, "op": "read"})
        page("window.zettelblock.shellCall('setAgentPermissions', { read: true }).then(() => 1)")
        until(lambda: client.call("getSettings")["agentPermissions"]["read"] is True)

        # The page calls (shellCall), read-only ones and the refusals. eval gives no promise
        # result, so the page keeps it in window.__t until the test reads it.
        calls = []

        def page_await(expr):
            page("window.__t = undefined; Promise.resolve().then(() => (" + expr + ")).then("
                 "r => window.__t = JSON.stringify({ result: r ?? null }), "
                 "e => window.__t = JSON.stringify({ error: { code: e.code ?? null, message: e.message } })); 0")
            raw = until(lambda: page("window.__t"), 10)
            if not raw:
                raise RuntimeError(f"no answer from the page for {expr}")
            return json.loads(raw)

        def page_call(label, method, params=None, only_shape=False):
            reply = page_await("window.zettelblock.shellCall(%s, %s)" % (json.dumps(method), json.dumps(params or {})))
            calls.append({"label": label, "method": method, "params": mask(params or {}), "reply": shape(reply) if only_shape else mask(reply)})

        page_call("settings", "getSettings")
        page_call("spell info", "spellInfo", only_shape=True)
        page_call("agents info", "agentsInfo", only_shape=True)
        page_call("tab order", "tabOrder", {"tabIds": [tab_b, tab_a]})
        page_call("a theme from the page", "setTheme", {"mode": "dark"})
        page_call("a path from the page", "save", {"path": a})
        page_call("an unknown page call", "noSuchCall")

        # The messages to the page: make each type happen, then take one sample of each.
        debug = lambda action, **p: client.call("debug", dict(p, action=action))  # noqa: E731
        with open(a, "a", encoding="utf-8", newline="\n") as fh:
            fh.write("From another program.\n")
        until(lambda: "From another program." in client.call("editor", {"tabId": tab_a, "op": "read"})["text"])
        client.call("editor", {"tabId": tab_a, "op": "setText", "args": {"text": "# Title\n\nWritten by the page.\n"}})
        client.call("setViewMode", {"tabId": tab_a, "mode": "plain"})
        client.call("setViewMode", {"tabId": tab_a, "mode": "markdown"})
        os.chmod(locked, 0o444)
        tab_locked = client.call("open", {"paths": [locked]})["tabs"][0]["tabId"]
        client.call("editor", {"tabId": tab_locked, "op": "setText", "args": {"text": "# Locked\n\nchange\n"}})
        # The ids of the test's own requests: no message of the page may carry them, or a
        # sample below could be the reply to a request of the page.
        mine = lambda kind: [m for m in debug("posted", type=kind)["messages"] if m.get(OWN_REQUEST[kind][0]) == OWN_REQUEST[kind][1]]  # noqa: E731
        taken = [kind for kind in OWN_REQUEST if mine(kind)]
        if taken:
            print(f"FAIL the page used the id of the test's own request: {taken}", flush=True)
            failures.append("own request ids")
        debug("postFromEditor", message={"type": "spell", "reqId": "wg-spell", "chunks": [{"id": "c1", "text": "Helo wrld"}]})
        debug("postFromEditor", message={"type": "spellSuggest", "reqId": "wg-suggest", "word": "helo"})
        debug("postFromEditor", message={"type": "spellIgnore", "word": "zzqx"})
        debug("postFromEditor", message={"type": "shellCall", "method": "getSettings", "callId": 900007})
        debug("fileDrag", phase="over", x=10, y=10)
        debug("runAction", name="settings")
        # A close that asks: an untitled tab with text, closed by the user, and the answer Cancel.
        debug("runAction", name="newTab")
        untitled = client.call("listTabs")["activeTabId"]
        client.call("editor", {"tabId": untitled, "op": "setText", "args": {"text": "unsaved"}})
        closing = threading.Thread(target=lambda: Client().call("debug", {"action": "runAction", "name": "closeTab"}))
        closing.start()
        dialog = until(lambda: debug("posted", type="dialog")["messages"])
        if dialog:
            debug("postFromEditor", message={"type": "dialogResult", "dialogId": dialog[-1]["dialogId"], "choice": "cancel"})
        closing.join(15)
        # The same tab, closed by an agent: it never discards the text, and no dialog opens.
        record("an agent's close of an untitled tab with text", "closeTab", {"tabId": untitled})
        client.call("closeTab", {"tabId": tab_b})
        until(lambda: debug("posted", type="written")["messages"] and debug("posted", type="writeFailed")["messages"], 15)
        until(lambda: mine("spellResult") and mine("spellSuggestResult") and mine("shellReply"), 15)
        samples = {}
        for kind in MESSAGE_TYPES:
            found = debug("posted", type=kind)["messages"]
            if kind in OWN_REQUEST:
                key, value = OWN_REQUEST[kind]
                found = [m for m in found if m.get(key) == value]
            samples[kind] = mask(found[0]) if found else None
        # Last, so that no earlier reply or sample changes: a save and a close that a change of
        # another program holds back, by an agent and by the page. The external that the page's
        # close gets is the sample of its type, because it has every field (the reason too).
        tab_held = client.call("open", {"paths": [held]})["tabs"][0]["tabId"]
        until(lambda: "Text." in client.call("editor", {"tabId": tab_held, "op": "read"})["text"])
        change_on_disk(tab_held, "From another program.\n")
        record("a save after a change on disk", "save", {"tabId": tab_held})
        merged(tab_held, "From another program.")
        change_on_disk(tab_held, "Again from another program.\n")
        record("a close after a change on disk", "closeTab", {"tabId": tab_held})
        merged(tab_held, "Again from another program.")
        change_on_disk(tab_held, "Third from another program.\n")
        page_call("a save after a change on disk", "save", {"tabId": tab_held})
        merged(tab_held, "Third from another program.")
        change_on_disk(tab_held, "Fourth from another program.\n")
        page_call("a close after a change on disk", "closeTab", {"tabId": tab_held})
        merged(tab_held, "Fourth from another program.")
        closed = [m for m in debug("posted", type="external")["messages"] if m.get("reason") == "close"]
        samples["external"] = mask(closed[0]) if closed else None
        client.call("closeTab", {"tabId": tab_held})

        # A second start, last: the recovery bar. While the app is closed, three copies in the
        # form that a quit keeps go into the store of the instance: for held.md and b.txt, whose
        # files open with the offer, and for c.csv, which the rename above took away, so its copy
        # becomes its own tab at the start. The page's choices end the two offers. The open sample
        # is one with the offer, and the recoveryDone sample comes from here.
        # The settings save waits for a pause, so the test waits for the file, and every second
        # start finds settings of the first.
        settings_file = os.path.join(zbtest.config_folder(INSTANCE), "settings.json")
        if not until(lambda: os.path.exists(settings_file), 10):
            print("FAIL the first start saved no settings", flush=True)
            failures.append("settings saved")
        # The second start uses the same instance, so it waits for the whole first app, whose web
        # view can hold the instance's folder for a while after the app has ended.
        first = zbtest.process_tree(proc.pid)
        zbtest.kill_own(proc, client.call("ping")["pid"])
        proc.wait(15)
        if not zbtest.wait_ended(first, zbtest.WEB_VIEW_WAIT):
            print(f"NOTE the web view of the first start still runs after {zbtest.WEB_VIEW_WAIT:.0f} s", flush=True)

        def answers():
            try:
                Client(0.5).call("ping")
                return True
            except Exception:  # noqa: BLE001
                return False

        # The new process starts only when the old one no longer holds the control channel.
        until(lambda: not answers(), 15)
        # The same start in every run: no session tabs of the first start, which depend on when its
        # settings were last saved, and no copies but the ones below.
        with open(settings_file, encoding="utf-8") as fh:
            settings = json.load(fh)
        for key in ("tabs", "activeTab", "windows", "viewStates"):
            settings.pop(key, None)
        with open(settings_file, "w", encoding="utf-8") as fh:
            json.dump(settings, fh)
        store = os.path.join(zbtest.config_folder(INSTANCE), "unsaved")
        shutil.rmtree(store, ignore_errors=True)
        os.makedirs(store, exist_ok=True)
        kept = {
            held: ("1".zfill(32) + "0000", "markdown", "# Held\n\nKept edits.\n"),
            b: ("2".zfill(32) + "0000", "plain", "plain text, kept\n"),
            c: ("3".zfill(32) + "0000", "table", "name,count\nkept,2\n"),
        }
        for file, (key, mode, text) in kept.items():
            with open(os.path.join(store, key + ".json"), "w", encoding="utf-8") as fh:
                json.dump({"name": os.path.basename(file), "mode": mode, "text": text, "recoveredFrom": file, "base": "base\n", "cause": "changedOnDisk"}, fh)
        proc = subprocess.Popen([args.app], env=env, **zbtest.launch_options())
        client = Client()

        def page_ready():
            try:
                return client.call("debug", {"action": "eval", "script": "!!window.zettelblock"}).get("result")
            except RuntimeError:
                return False  # the editor is not ready yet

        until(page_ready, 30)
        offered = until(lambda: [m for m in debug("posted", type="open")["messages"] if "recovery" in m and m.get("path") == held], 30)
        samples["open"] = mask(offered[0]) if offered else None
        # The files open one after the other at the start, so each lookup waits for its tab.
        tab_of = lambda path: until(lambda: next((t["tabId"] for t in client.call("listTabs")["tabs"] if t.get("path") == path), None), 30)  # noqa: E731
        tab_held, tab_b = tab_of(held), tab_of(b)
        page_call("recovery, an unknown action", "recoveryAction", {"tabId": tab_held, "action": "keep"})
        page_call("recovery, discard", "recoveryAction", {"tabId": tab_held, "action": "discard"})
        page_call("recovery, open separately", "recoveryAction", {"tabId": tab_b, "action": "openSeparately"})
        page_call("recovery, a tab without kept edits", "recoveryAction", {"tabId": tab_held, "action": "discard"})
        done = until(lambda: debug("posted", type="recoveryDone")["messages"])
        samples["recoveryDone"] = mask(done[0]) if done else None
        # What happened on disk: discard deleted its copy, and the other two copies were written
        # again as the copies of their own tabs, named recovered_ and the file's name, with no cause.
        def copy_of(file):
            path = os.path.join(store, kept[file][0] + ".json")
            return json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {}

        names = [t.get("title") for t in client.call("listTabs")["tabs"]]
        for label, ok in (
            ("discard deleted its copy", not os.path.exists(os.path.join(store, kept[held][0] + ".json"))),
            ("open separately kept the copy as the tab's own, with no cause", copy_of(b).get("name") == "recovered_b.txt" and "cause" not in copy_of(b) and copy_of(b).get("text") == kept[b][2]),
            ("a file gone at the start gave its copy its own tab, with no cause", copy_of(c).get("name") == "recovered_c.csv" and "cause" not in copy_of(c)),
            ("the separate tabs are named after their files", "recovered_b.txt" in names and "recovered_c.csv" in names),
        ):
            if not ok:
                print(f"FAIL {label}", flush=True)
                failures.append(label)
        compare("control_replies.json", replies, failures)
        compare("page_calls.json", calls, failures)
        missing = [k for k, v in samples.items() if v is None]
        # The reply to the test's getSettings holds the settings, not the answer to another call.
        reply = (samples.get("shellReply") or {}).get("result")
        if not (isinstance(reply, dict) and "keymap" in reply):
            print(f"FAIL the shellReply sample is not the getSettings reply: {str(reply)[:80]}", flush=True)
            failures.append("shellReply sample")
        compare("page_messages.json", {"messages": samples, "notCaptured": NOT_CAPTURED, "missing": missing}, failures)
        if mask.codes_shown:
            print(f"FAIL a text shows the code of a system error: {mask.codes_shown[:3]}", flush=True)
            failures.append("a system error code in a text")
    finally:
        # The app of this run, through its own Popen: a test ends no process by an id it read.
        zbtest.kill_own(proc)
        try:
            proc.wait(15)
            zbtest.remove_fixed_test_instance(INSTANCE)
        finally:
            # The work folder goes in every case, also after a run that stopped early or an app
            # that did not end in time. Its read-only file first, as Windows does not remove one.
            if os.path.exists(locked):
                os.chmod(locked, 0o666)
            shutil.rmtree(work, ignore_errors=True)
    print("FAILS:", failures)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
