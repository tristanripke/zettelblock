"""Live check of recovery copies, debug build: text that cannot reach its file is never dropped.

A quit, or a close by an agent, never drops the text of a tab whose file was deleted, whose write
failed, or whose file another program made binary. The text goes into the store of unsaved text as
a recovery copy, with its file and the cause. At the next start, the newest copy of a file that
exists and opens is an offer on the bar of that file's own tab. Every other copy comes back as an
untitled tab named recovered_ and the file's name: a copy of a file that is gone or does not open,
and an older copy of a file that has a newer one. Only the user's choice on the bar ends an offer,
and only discard deletes a copy. An agent cannot close a tab whose text has no other place.
It sends no key input. It starts the app three times in one instance.

    npm run build (in web), then cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/recovery.py
"""
import glob
import json
import os
import stat
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails, until  # noqa: E402

ZBLOCK = zbtest.zblock_path()
INSTANCE = zbtest.unique_instance("recovery")
ENV = zbtest.app_env(INSTANCE)
STORE = os.path.join(zbtest.config_folder(INSTANCE), "unsaved")


def zb(*args, stdin=None):
    r = subprocess.run([ZBLOCK, *args], env=ENV, input=stdin, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


def tabs():
    return json.loads(zb("tabs", "--json")[1])["tabs"]


def tab_of(path):
    return next((t for t in tabs() if t["path"] == path), None)


def same_path(a, b):
    return bool(a) and bool(b) and os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def copies():
    """The stored copies, by key."""
    out = {}
    for p in glob.glob(os.path.join(STORE, "*.json")):
        with open(p, encoding="utf-8") as f:
            out[os.path.basename(p)[:-len(".json")]] = json.load(f)
    return out


def offers_of(path):
    """The keys of the copies that are offers for the file (a file and a cause), oldest first."""
    return sorted(k for k, d in copies().items() if same_path(d.get("recoveredFrom"), path) and d.get("cause"))


def page_ready(c):
    try:
        return c.call("debug", {"action": "eval", "script": "!!window.zettelblock"}).get("result")
    except RuntimeError:
        return False  # the editor is not ready yet


def posted(c, kind):
    return c.call("debug", {"action": "posted", "type": kind})["messages"]


def offered(c, path):
    """The open messages of the file's tab that carry an offer, in the order the Shell sent them."""
    return [m for m in posted(c, "open") if same_path(m.get("path"), path) and "recovery" in m]


def titled(c, title):
    """The id of the tab with this title, or None."""
    return next((t["tabId"] for t in c.call("listTabs")["tabs"] if t.get("title") == title), None)


def titles(c):
    return [t.get("title") for t in c.call("listTabs")["tabs"]]


def text_of(c, tab, marker):
    """The editor's text of the tab once it holds the marker, or None."""
    try:
        return zbtest.wait_text(c, tab, contains=marker, timeout=30)
    except RuntimeError:
        return None


def page_call(c, method, params):
    """A shellCall from the page, as the recovery bar sends it: {"r": result}, {"e": message}, or
    None when the page gave no answer. eval gives no promise result, so the page keeps it in
    window.__r until the test reads it."""
    c.call("debug", {"action": "eval", "script": "window.__r = undefined; window.zettelblock.shellCall(%s, %s).then(r => window.__r = JSON.stringify({ r }), e => window.__r = JSON.stringify({ e: e.message })); 0" % (json.dumps(method), json.dumps(params))})
    if not until(lambda: zbtest.page_eval(c, "window.__r"), 10):
        return None
    return json.loads(zbtest.page_eval(c, "window.__r"))


def start(c, label, files, names):
    """Waits until the page is ready, each file has its tab, and each name has its tab. A start whose
    page does not load ends the test here with one line, as every later check needs the page."""
    page = until(lambda: page_ready(c), 60)
    check(f"{label}: the page loads", page)
    if not page:
        raise SystemExit(f"{label}: the page did not load within 60 s.")
    found = until(lambda: all(zbtest.tab_of(c, f) for f in files) and all(titled(c, n) for n in names), 30)
    check(f"{label}: the tabs of the start are there", found, str(titles(c)))


work = zbtest.work_folder("recovery")
gone = os.path.join(work, "gone.md")
locked = os.path.join(work, "locked.md")
locked2 = os.path.join(work, "locked2.md")
agent = os.path.join(work, "agent.md")
binary = os.path.join(work, "binary.md")
# A second gone.md in another folder: its separate tab must not take the name of the first one.
gone_again = os.path.join(work, "again", "gone.md")
BINARY = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"
for p, t in ((gone, "# gone\n"), (locked, "# locked\n"), (locked2, "# locked2\n"), (agent, "# agent\n"), (binary, "# binary\n")):
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(t)


try:
    # Start 1 keeps its copies. Each file's text cannot reach the file, so the quit keeps a copy.
    with zbtest.app(INSTANCE, gone, timeout=90, keep_settings=True) as (proc, c):
        until(lambda: zbtest.tab_of(c, gone), 60)
        time.sleep(0.5)
        zb("open", locked, locked2, agent, binary, "--no-focus")
        # 1. The file is deleted (for example a git checkout), then the user goes on typing.
        os.remove(gone)
        check("the tab knows the file is gone", until(lambda: tab_of(gone)["deletedOnDisk"]))
        zb("insert", gone, "--at", "end", stdin="TYPED AFTER THE DELETE\n")
        # 2. The write fails: the file is read-only. Two such files, so that start 2 has an offer
        # for each of the bar's choices.
        os.chmod(locked, stat.S_IREAD)
        zb("insert", locked, "--at", "end", stdin="TYPED INTO A READ-ONLY FILE\n")
        check("the failed write shows as dirty", until(lambda: tab_of(locked)["dirty"]))
        os.chmod(locked2, stat.S_IREAD)
        zb("insert", locked2, "--at", "end", stdin="TYPED INTO THE SECOND READ-ONLY FILE\n")
        until(lambda: tab_of(locked2)["dirty"])
        # 3. An agent must not discard text that has no file.
        os.remove(agent)
        until(lambda: tab_of(agent)["deletedOnDisk"])
        zb("insert", agent, "--at", "end", stdin="AGENT TEXT AFTER THE DELETE\n")
        time.sleep(0.8)
        code, _, err = zb("close", agent)
        check("an agent cannot close a tab whose file is gone and that has text", code == 1 and tab_of(agent) is not None, f"{code} {err}")
        code, _, err = zb("close", locked)
        check("an agent cannot close a tab whose write fails", code == 1 and tab_of(locked) is not None, f"{code} {err}")
        # 4. Another program makes the open file binary, then the user types.
        with open(binary, "wb") as f:
            f.write(BINARY)
        check("the refused reload marks the tab", until(lambda: tab_of(binary)["dirty"]))
        zb("insert", binary, "--at", "end", stdin="TYPED AFTER THE FILE TURNED BINARY\n")
        time.sleep(0.8)
        with open(binary, "rb") as f:
            check("the binary file is not overwritten by autosave", f.read() == BINARY)
        # The app and its web view: the next start in the same instance waits until all have ended.
        tree = zbtest.process_tree(proc.pid)

    kept = copies()
    texts = [d["text"] for d in kept.values()]
    check("at quit, the text of the deleted file is kept", any("TYPED AFTER THE DELETE" in t for t in texts), str(len(texts)))
    check("at quit, the text of the failed write is kept", any("TYPED INTO A READ-ONLY FILE" in t for t in texts))
    check("at quit, the agent's text of the deleted file is kept", any("AGENT TEXT AFTER THE DELETE" in t for t in texts))
    check("at quit, the text of the file that turned binary is kept", any("TYPED AFTER THE FILE TURNED BINARY" in t for t in texts))
    with open(binary, "rb") as f:
        check("the binary file is not overwritten at quit", f.read() == BINARY)
    causes = sorted((os.path.basename(d.get("recoveredFrom") or "?"), d.get("cause")) for d in kept.values())
    check("each recovery copy names its file and why it was kept", causes == [
        ("agent.md", "fileDeleted"), ("binary.md", "writeFailed"), ("gone.md", "fileDeleted"),
        ("locked.md", "writeFailed"), ("locked2.md", "writeFailed")], str(causes))
    first = {os.path.basename(d.get("recoveredFrom") or "?"): k for k, d in kept.items()}

    # Start 2: the offers of the files that exist and open, and the separate tabs of the others.
    SEPARATE = {"recovered_gone.md": gone, "recovered_agent.md": agent, "recovered_binary.md": binary}
    zbtest.wait_ended(tree)
    with zbtest.app(INSTANCE, timeout=90, keep_settings=True) as (proc, c):
        start(c, "start 2", [locked, locked2], SEPARATE)
        for path in (locked, locked2):
            name = os.path.basename(path)
            got = offered(c, path) if until(lambda: offered(c, path), 30) else []
            want = {"text": kept[first[name]]["text"], "cause": "writeFailed"}
            check(f"the start opens {name} with its kept text on the bar", bool(got) and got[0]["recovery"] == want, str(got[:1])[:200])
            check(f"the tab of {name} shows the file as it is", bool(got) and got[0].get("text") == f"# {name[:-3]}\n", str(got[:1])[:200])
        names = titles(c)
        check("a kept text of a file that exists gets no tab of its own", not any(n and n.startswith("recovered_locked") for n in names), str(names))
        check("a file that does not open gets no tab", zbtest.tab_of(c, binary) is None)
        markers = {"recovered_gone.md": "TYPED AFTER THE DELETE", "recovered_agent.md": "AGENT TEXT AFTER THE DELETE", "recovered_binary.md": "TYPED AFTER THE FILE TURNED BINARY"}
        for title, marker in markers.items():
            tab = titled(c, title)
            check(f"the copy of a file that is gone or does not open is back as {title}", bool(tab) and text_of(c, tab, marker) is not None, str(names))
        dots = [t for t in c.call("listTabs")["tabs"] if t.get("title") in markers]
        check("a recovered tab has the dot", len(dots) == 3 and all(t["dirty"] for t in dots), str([(t.get("title"), t.get("dirty")) for t in dots]))
        now = copies()
        for title, path in SEPARATE.items():
            d = now.get(first[os.path.basename(path)], {})
            check(f"the copy of {title} is written again in place, with that name and no cause", d.get("name") == title and "cause" not in d and same_path(d.get("recoveredFrom"), path) and d.get("text") == kept[first[os.path.basename(path)]]["text"], str(d)[:160])
        check("the offers' copies stay as the quit kept them", all(now.get(first[n]) == kept[first[n]] for n in ("locked.md", "locked2.md")))

        # Closing the tab keeps the offer, and the next open of the file offers it again.
        c.call("closeTab", {"tabId": zbtest.tab_of(c, locked)})
        before = len(offered(c, locked))
        c.call("open", {"paths": [locked]})
        check("opening the file again offers it again", until(lambda: len(offered(c, locked)) > before, 10))
        # Read after the reopen, so a delete that comes late after the close fails here too.
        check("closing the tab keeps the copy", copies().get(first["locked.md"]) == kept[first["locked.md"]])

        # Open separately: the copy is written again in place as the copy of its own tab.
        tab2 = zbtest.tab_of(c, locked2)
        reply = page_call(c, "recoveryAction", {"tabId": tab2, "action": "openSeparately"})
        check("open separately answers ok", reply == {"r": {"ok": True}}, str(reply))
        check("open separately ends with recoveryDone for the file's tab", until(lambda: any(m.get("docId") == tab2 for m in posted(c, "recoveryDone"))))
        tab = titled(c, "recovered_locked2.md") if until(lambda: titled(c, "recovered_locked2.md"), 10) else None
        check("open separately opens the tab recovered_locked2.md with the kept text", bool(tab) and text_of(c, tab, "TYPED INTO THE SECOND READ-ONLY FILE") is not None, str(titles(c)))
        d = copies().get(first["locked2.md"], {})
        check("open separately keeps the copy in place, as the tab's own, with no cause", d.get("name") == "recovered_locked2.md" and "cause" not in d and d.get("text") == kept[first["locked2.md"]]["text"], str(d)[:160])
        with open(locked2, encoding="utf-8") as f:
            check("open separately leaves the file as it is", f.read() == "# locked2\n")
        reply = page_call(c, "recoveryAction", {"tabId": tab2, "action": "openSeparately"})
        check("after open separately the file's tab has no offer", reply == {"e": "The tab has no kept edits."}, str(reply))

        # A second quit with a failed write for locked.md keeps a second copy beside the offer, and
        # a second gone.md (in another folder) keeps a copy whose separate tab needs a number.
        zb("insert", locked, "--at", "end", stdin="SECOND TEXT FOR THE READ-ONLY FILE\n")
        until(lambda: tab_of(locked)["dirty"])
        os.makedirs(os.path.dirname(gone_again))
        with open(gone_again, "w", encoding="utf-8", newline="\n") as f:
            f.write("# gone again\n")
        zb("open", gone_again, "--no-focus")
        until(lambda: tab_of(gone_again), 30)
        os.remove(gone_again)
        until(lambda: tab_of(gone_again)["deletedOnDisk"])
        zb("insert", gone_again, "--at", "end", stdin="TYPED AFTER THE SECOND DELETE\n")
        until(lambda: tab_of(gone_again)["dirty"])
        tree = zbtest.process_tree(proc.pid)

    second = copies()
    check("a quit keeps an offer that the user did not choose on", second.get(first["locked.md"]) == kept[first["locked.md"]])
    newer = [k for k in offers_of(locked) if k != first["locked.md"]]
    check("a second failed write of the file keeps a second copy", len(newer) == 1 and "SECOND TEXT FOR THE READ-ONLY FILE" in second[newer[0]]["text"], str(offers_of(locked)))
    newest = newer[-1] if newer else None
    again = offers_of(gone_again)
    check("the second deleted gone.md is kept as a copy", len(again) == 1 and second[again[0]].get("cause") == "fileDeleted", str(again))

    # Start 3: two copies of one file, a name that is taken, and discard.
    zbtest.wait_ended(tree)
    with zbtest.app(INSTANCE, timeout=90, keep_settings=True) as (proc, c):
        start(c, "start 3", [locked], ["recovered_locked.md", "recovered_gone 2.md"])
        got = offered(c, locked) if until(lambda: offered(c, locked), 30) else []
        check("of two copies of a file, the newest is the offer", bool(got) and "SECOND TEXT FOR THE READ-ONLY FILE" in got[0]["recovery"]["text"] and got[0]["recovery"]["cause"] == "writeFailed", str(got[:1])[:200])
        tab = titled(c, "recovered_locked.md")
        check("the older copy is back as recovered_locked.md", bool(tab) and text_of(c, tab, "TYPED INTO A READ-ONLY FILE") is not None, str(titles(c)))
        d = copies().get(first["locked.md"], {})
        check("the older copy is written again in place, with that name and no cause", d.get("name") == "recovered_locked.md" and "cause" not in d, str(d)[:160])
        tab = titled(c, "recovered_gone 2.md")
        check("a taken name gets the lowest free number before the extension", bool(tab) and text_of(c, tab, "TYPED AFTER THE SECOND DELETE") is not None, str(titles(c)))
        names = titles(c)
        check("the separate tabs of start 2 come back after a restart", all(n in names for n in ("recovered_gone.md", "recovered_agent.md", "recovered_binary.md", "recovered_locked2.md")), str(names))

        # Discard deletes the offer's copy and nothing else.
        tab = zbtest.tab_of(c, locked)
        reply = page_call(c, "recoveryAction", {"tabId": tab, "action": "discard"})
        check("discard answers ok", reply == {"r": {"ok": True}}, str(reply))
        check("discard ends with recoveryDone for the file's tab", until(lambda: any(m.get("docId") == tab for m in posted(c, "recoveryDone"))))
        check("discard deletes the offer's copy", bool(newest) and until(lambda: newest not in copies(), 5))
        # A second discard reads later: "The tab closed." would mean the discard closed the tab.
        again = page_call(c, "recoveryAction", {"tabId": tab, "action": "discard"})
        check("discard leaves the file's tab open, with no offer", zbtest.tab_of(c, locked) == tab and again == {"e": "The tab has no kept edits."}, str(again))
        c.call("closeTab", {"tabId": tab})
        opens = lambda: [m for m in posted(c, "open") if same_path(m.get("path"), locked)]  # noqa: E731
        before = len(opens())
        c.call("open", {"paths": [locked]})
        reopened = until(lambda: len(opens()) > before, 10)
        check("after discard the file opens with no offer", reopened and "recovery" not in opens()[-1], str(opens()[-1:])[:200])

    left = set(copies())
    want = (set(kept) | set(second)) - {newest}
    check("only discard deleted a copy", left == want, f"missing {sorted(want - left)} extra {sorted(left - want)}")
finally:
    for p in (locked, locked2):
        if os.path.exists(p):
            os.chmod(p, stat.S_IWRITE | stat.S_IREAD)
    # The folders of the first start stay for the next one. Should the script stop in between, they go here.
    zbtest.remove_instance_folders(INSTANCE)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
