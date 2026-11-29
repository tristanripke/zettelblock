"""Live check of the save protocol from the page, debug build.

save_race.py posts the page's messages itself. This one lets the real page do it: the editor types (a
transaction in the page, no key input), another program writes the file, and the page's own autosave,
merge and retry run against the real Shell.

    npm run build (in web), then cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/save_page.py
"""
import json
import os
import stat
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails, until  # noqa: E402

INSTANCE = zbtest.unique_instance("savepage")


O = "title\n\nfirst line\n\nlast line\n"
work = zbtest.work_folder("savepage")
path = os.path.join(work, "a.md")


def write(text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


reads = {"all": 0, "missing": 0, "locked": 0}


def disk():
    """The file as another program reads it. A brief lock at the moment of a replace is counted and tried again.
    A read that finds no file is counted too: an atomic save must never leave a moment without the file."""
    for _ in range(100):
        reads["all"] += 1
        try:
            with open(path, encoding="utf-8") as f:
                return f.read()
        except FileNotFoundError:
            reads["missing"] += 1
        except PermissionError:
            reads["locked"] += 1
        time.sleep(0.005)
    raise RuntimeError("the file stayed away")


write(O)
with zbtest.app(INSTANCE, path, timeout=90) as (proc, c):
    until(lambda: zbtest.tab_of(c, path), 60)
    time.sleep(0.8)
    tab = zbtest.tab_of(c, path)
    DOC = "const zb = window.zettelblock; const d = zb.docs.get(%s) ?? zb.active();" % json.dumps(tab)

    def page(script):
        return json.loads(zbtest.page_eval(c, "JSON.stringify((() => { %s %s })())" % (DOC, script)))

    def text():
        return page("return d.view.state.doc.toString();")

    def type_after(find, insert, flush=False):
        """A user edit in the page after the first `find`. With flush, the page's autosave goes at once."""
        page("const at = d.view.state.doc.toString().indexOf(%s) + %d; d.view.dispatch({ changes: { from: at, insert: %s }, userEvent: 'input.type' }); %s return 1;"
             % (json.dumps(find), len(find), json.dumps(insert), "d.flush();" if flush else ""))

    def page_dirty():
        return page("return d.isDirty;")

    def shell_dirty():
        return next((t.get("dirty") for t in c.call("listTabs")["tabs"] if t.get("tabId") == tab), None)

    # A normal save: clean once the Shell has written it.
    type_after("first line", ", typed")
    check("a typed line is saved, and the tab is clean then", until(lambda: disk() == text() and not page_dirty()), repr(disk()))

    # Another program writes the file, and the page's save goes before the watcher has reported it.
    write(disk().replace("last line", "last line, from an agent"))
    type_after("typed", " more", flush=True)
    both = lambda: "typed more" in text() and "from an agent" in text()  # noqa: E731
    check("a save that crosses a disk change keeps both changes in the editor", until(both), repr(text()))
    check("and on the disk, with the tab clean", until(lambda: disk() == text() and not page_dirty()), repr(disk()))

    # A write that fails (a read-only file) keeps the tab dirty, and the page tries again.
    os.chmod(path, stat.S_IREAD)
    type_after("typed more", " again", flush=True)
    time.sleep(1.2)
    check("a failed write keeps the tab dirty on the page and in the Shell", page_dirty() and shell_dirty() is True and "again" not in disk(), f"page {page_dirty()} shell {shell_dirty()} disk {disk()!r}")
    os.chmod(path, stat.S_IREAD | stat.S_IWRITE)
    check("once the file can be written, the page's retry saves it", until(lambda: disk() == text() and not page_dirty(), 12), repr(disk()))

    # The user and the other program change the same line. The user's text stays, and the bar says so.
    type_after("title", " (user)")
    write(disk().replace("title", "title (agent)"))
    note = lambda: page("const b = d.view.dom.querySelector('.zb-agentbar'); return b && !b.hidden ? (b.querySelector('.zb-agentbar-text')?.textContent ?? '') + '|' + !!b.querySelector('[data-fk=\"agentbar:disk\"]') : null;")  # noqa: E731
    check("a conflict keeps the user's text and shows the note with Use the disk version", until(lambda: (note() or "").endswith("|true") and "title (user)" in text()), f"{note()} {text()!r}")
    check("the user's text is saved over the conflict, and the tab is clean", until(lambda: disk() == text() and not page_dirty()), repr(disk()))
    page("d.view.dom.querySelector('[data-fk=\"agentbar:disk\"]')?.click(); return 1;")
    check("Use the disk version takes the other program's line, and saves it", until(lambda: "title (agent)" in text() and disk() == text()), repr(text()))

try:
    os.chmod(path, stat.S_IREAD | stat.S_IWRITE)
except OSError:
    pass
print(f"NOTE reads of the file while the app saved: {reads['all']}, {reads['locked']} of them met a brief lock")
check("no read found the file missing during a save", reads["missing"] == 0, str(reads["missing"]))
print("FAILS:", fails)
sys.exit(zbtest.exit_code())
